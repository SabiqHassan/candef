/**
 * Private, local-folder research-cache backup (D-15 / P-30). Plain backups keep differing copies side
 * by side. Encrypted backups use AES-256-GCM, authenticate paths, retain previous ciphertext, and
 * verify plaintext before publishing the manifest. Files are read in chunks, so gigabyte datasets
 * never sit in memory. No network or secrets in metadata; the passphrase comes exclusively from
 * CANDEF_BACKUP_PASSPHRASE.
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes, scryptSync } from "node:crypto";
import {
  closeSync,
  constants,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  readSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { z } from "zod";
import { AuthoringError } from "./authoring";

export interface BackupResult {
  copied: number;
  unchanged: number;
  conflicts: string[];
  files: number;
  excluded: number;
  previous: string[];
}

const inside = (child: string, parent: string) => {
  const rel = relative(parent, child);
  return rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
};

/** Resolve existing ancestors too, so a junction cannot bypass the repository/cache guards. */
function physical(path: string): string {
  const abs = resolve(path);
  if (existsSync(abs)) return realpathSync(abs);
  const parent = dirname(abs);
  return parent === abs ? abs : join(physical(parent), relative(parent, abs));
}

/** A relative POSIX path that is safe on Windows too: no "..", reserved name or odd character. */
const validPath = (path: string) =>
  path
    .split("/")
    .every(
      (p) =>
        p !== "" &&
        !/[\\:<>"|?*]|[. ]$/.test(p) &&
        ![...p].some((c) => c < " ") &&
        !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(p),
    );

/** Reject symlinks/junctions in stored and output paths, including metadata files. */
function safeFile(root: string, rel: string): string {
  if (!validPath(rel)) throw new AuthoringError("backup contains an unsafe relative path");
  let path = root;
  for (const part of rel.split("/")) {
    path = join(path, part);
    if (lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink())
      throw new AuthoringError("backup paths must not contain symlinks");
  }
  return path;
}

function walk(dir: string, base = dir): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const abs = join(dir, entry.name);
    if (entry.isDirectory()) return walk(abs, base);
    if (!entry.isFile())
      throw new AuthoringError("cache must contain only regular files and directories");
    return relative(base, abs).replaceAll("\\", "/");
  });
}

/** Hands a file, or the bytes from `start` to `end`, to `use` one chunk at a time. */
function eachChunk(file: string, use: (chunk: Buffer) => void, start = 0, end = Infinity) {
  const fd = openSync(file, "r");
  const buffer = Buffer.alloc(1024 * 1024);
  try {
    for (let at = start; at < end;) {
      const n = readSync(fd, buffer, 0, Math.min(buffer.length, end - at), at);
      if (!n) break;
      use(buffer.subarray(0, n));
      at += n;
    }
  } finally {
    closeSync(fd);
  }
}

/** Creates `file` from the chunks `feed` passes on. */
function writeNew(file: string, feed: (write: (chunk: Buffer) => void) => void) {
  const fd = openSync(file, "wx");
  try {
    feed((chunk) => writeFileSync(fd, chunk));
  } finally {
    closeSync(fd);
  }
}

/** SHA-256 and size of the chunks `feed` passes on. */
function digest(feed: (use: (chunk: Buffer) => void) => void) {
  const hash = createHash("sha256");
  let bytes = 0;
  feed((chunk) => {
    hash.update(chunk);
    bytes += chunk.length;
  });
  return { sha256: hash.digest("hex"), bytes };
}
type Digest = ReturnType<typeof digest>;

const hashFile = (file: string) => digest((use) => eachChunk(file, use));
const same = (a: Digest, b: Digest) => a.sha256 === b.sha256 && a.bytes === b.bytes;

/** Puts `file` in place in one step; the temporary file never survives a failure. */
function replaceFile(file: string, write: (tmp: string) => void) {
  const tmp = `${file}.tmp-${randomBytes(12).toString("hex")}`;
  try {
    write(tmp);
    renameSync(tmp, file);
  } finally {
    rmSync(tmp, { force: true });
  }
}

const writeJson = (file: string, value: unknown) =>
  replaceFile(file, (tmp) => writeFileSync(tmp, JSON.stringify(value, null, 2), { flag: "wx" }));

const StoredPath = z.string().refine(validPath);
const Sha256 = z.string().regex(/^[0-9a-f]{64}$/);
const ManifestFile = z.object({
  path: StoredPath,
  sha256: Sha256,
  bytes: z.int().nonnegative(),
  stored: StoredPath,
  storedSha256: Sha256,
});
type ManifestFile = z.infer<typeof ManifestFile>;
const Manifest = z
  .object({ encrypted: z.boolean(), files: z.array(ManifestFile) })
  .refine(
    ({ encrypted, files }) =>
      new Set(files.map((f) => f.path)).size === files.length &&
      new Set(files.map((f) => f.stored)).size === files.length &&
      (!encrypted || files.every((f) => f.stored === `${f.path}.enc`)),
  );

/** Reads the manifest; the first plain backups had no `encrypted` flag and no stored names. */
function readManifest(root: string, legacy = false): z.infer<typeof Manifest> {
  try {
    const data = JSON.parse(readFileSync(safeFile(root, "manifest.json"), "utf8"));
    if (legacy) {
      data.encrypted ??= false;
      if (!data.encrypted)
        for (const f of data.files)
          if (f.stored === undefined) Object.assign(f, { stored: f.path, storedSha256: f.sha256 });
    }
    return Manifest.parse(data);
  } catch {
    throw new AuthoringError("backup manifest is missing or invalid");
  }
}

function writeManifest(root: string, encrypted: boolean, files: ManifestFile[]) {
  const generatedAt = new Date().toISOString();
  writeJson(safeFile(root, "manifest.json"), { generatedAt, encrypted, files });
}

// ---- Encryption -----------------------------------------------------------------------------

const MAGIC = Buffer.from("CANDEFB1");
const CHECK = Buffer.from("CANDEF backup key check v1");
const IV_BYTES = 12;
const TAG_BYTES = 16;
const HEADER_BYTES = MAGIC.length + IV_BYTES;
const KDF = { kdf: "scrypt", N: 2 ** 15, r: 8, p: 1 } as const;
const KeyFile = z.object({
  kdf: z.literal(KDF.kdf),
  N: z.literal(KDF.N),
  r: z.literal(KDF.r),
  p: z.literal(KDF.p),
  salt: z.string().regex(/^[0-9a-f]{32}$/),
  check: z
    .string()
    .regex(/^[0-9a-f]+$/)
    .length((IV_BYTES + CHECK.length + TAG_BYTES) * 2),
});

function passphrase(): string {
  const value = process.env.CANDEF_BACKUP_PASSPHRASE;
  if (!value || value.length < 16)
    throw new AuthoringError(
      "CANDEF_BACKUP_PASSPHRASE is required and must contain at least 16 characters",
    );
  return value;
}

const deriveKey = (secret: string, salt: Buffer) =>
  scryptSync(secret, salt, 32, { ...KDF, maxmem: 64 * 1024 * 1024 });

/** A new key, and the metadata that later proves the passphrase: IV + encrypted check text + tag. */
function createKey() {
  const salt = randomBytes(16);
  const key = deriveKey(passphrase(), salt);
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const check = Buffer.concat([iv, cipher.update(CHECK), cipher.final(), cipher.getAuthTag()]);
  return { key, metadata: { ...KDF, salt: salt.toString("hex"), check: check.toString("hex") } };
}

function readKey(root: string): Buffer {
  const secret = passphrase();
  const file = safeFile(root, "backup-key.json");
  if (!existsSync(file)) throw new AuthoringError("backup-key.json is missing");
  try {
    const { salt, check } = KeyFile.parse(JSON.parse(readFileSync(file, "utf8")));
    const key = deriveKey(secret, Buffer.from(salt, "hex"));
    const sealed = Buffer.from(check, "hex");
    const decipher = createDecipheriv("aes-256-gcm", key, sealed.subarray(0, IV_BYTES));
    decipher.setAuthTag(sealed.subarray(-TAG_BYTES));
    const text = decipher.update(sealed.subarray(IV_BYTES, -TAG_BYTES));
    if (!Buffer.concat([text, decipher.final()]).equals(CHECK)) throw new Error();
    return key;
  } catch {
    throw new AuthoringError("wrong backup passphrase or invalid backup-key.json");
  }
}

/** Encrypted files are magic + IV + ciphertext + tag; the tag also covers the relative path. */
function encryptFile(src: string, dest: string, rel: string, key: Buffer) {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key, iv).setAAD(Buffer.from(rel));
  writeNew(dest, (write) => {
    write(Buffer.concat([MAGIC, iv]));
    eachChunk(src, (chunk) => write(cipher.update(chunk)));
    write(Buffer.concat([cipher.final(), cipher.getAuthTag()]));
  });
}

/** Passes on a stored file's plaintext, and throws at the end if it is not authentic. */
function readPlain(
  file: string,
  rel: string,
  key: Buffer | undefined,
  use: (chunk: Buffer) => void,
) {
  if (!key) return eachChunk(file, use);
  const end = statSync(file).size - TAG_BYTES;
  const edges: Buffer[] = [];
  const keep = (chunk: Buffer) => edges.push(Buffer.from(chunk));
  eachChunk(file, keep, 0, HEADER_BYTES);
  eachChunk(file, keep, Math.max(end, 0));
  const [header, tag] = edges;
  if (end < HEADER_BYTES || !header!.subarray(0, MAGIC.length).equals(MAGIC))
    throw new AuthoringError("invalid encrypted backup file");
  const decipher = createDecipheriv("aes-256-gcm", key, header!.subarray(MAGIC.length));
  decipher.setAAD(Buffer.from(rel)).setAuthTag(tag!);
  eachChunk(file, (chunk) => use(decipher.update(chunk)), HEADER_BYTES, end);
  use(decipher.final());
}

/** Whether a stored file decrypts to exactly this content. */
const holds = (file: string, rel: string, key: Buffer | undefined, content: Digest) =>
  same(
    digest((use) => readPlain(file, rel, key, use)),
    content,
  );

// ---- Commands -------------------------------------------------------------------------------

export function backupCache(cacheDir: string, targetDir: string, repoRoot: string): BackupResult;
export function backupCache(
  cacheDir: string,
  targetDir: string,
  repoRoot: string,
  options: { encrypt?: boolean; exclude?: string[] },
): BackupResult | Promise<BackupResult>;
export function backupCache(
  cacheDir: string,
  targetDir: string,
  repoRoot: string,
  { encrypt = false, exclude = [] }: { encrypt?: boolean; exclude?: string[] } = {},
): BackupResult | Promise<BackupResult> {
  const cache = physical(cacheDir);
  const target = physical(targetDir);
  const repo = physical(repoRoot);
  if (inside(target, repo))
    throw new AuthoringError(
      "the backup must be outside the repository (captures never enter Git)",
    );
  if (inside(target, cache) || inside(cache, target))
    throw new AuthoringError("the backup must not overlap the cache itself");
  if (!existsSync(cache)) throw new AuthoringError(`no cache at ${cache}`);
  if (!exclude.every((prefix) => validPath(prefix.replace(/\/$/, ""))))
    throw new AuthoringError("--exclude must be a relative POSIX path prefix");
  const all = walk(cache);
  const files = all.filter((rel) => !exclude.some((prefix) => rel.startsWith(prefix)));
  for (const rel of files) {
    if (!validPath(rel) || /^(manifest|backup-key)\.json(\/|$)/.test(rel))
      throw new AuthoringError("cache contains an unsafe or reserved backup path");
    if (inside(safeFile(target, encrypt ? `${rel}.enc` : rel), repo))
      throw new AuthoringError("the backup must not write files inside the repository");
  }
  const old = existsSync(safeFile(target, "manifest.json"))
    ? readManifest(target, true)
    : undefined;
  if (old && old.encrypted !== encrypt)
    throw new AuthoringError("cannot mix encrypted and plain backups in one destination");
  if (!encrypt && existsSync(safeFile(target, "backup-key.json")))
    throw new AuthoringError("cannot write a plain backup into an encrypted destination");
  const result: BackupResult = {
    copied: 0,
    unchanged: 0,
    conflicts: [],
    files: files.length,
    excluded: all.length - files.length,
    previous: [],
  };
  return encrypt
    ? encryptedBackup(cache, target, files, old?.files, result)
    : plainBackup(cache, target, files, result);
}

function plainBackup(cache: string, target: string, files: string[], result: BackupResult) {
  const manifest = files.map((rel): ManifestFile => {
    const src = join(cache, rel);
    const plain = hashFile(src);
    /** Whether a stored file has this content; undefined when there is no such file. */
    const matches = (name: string) => {
      const file = safeFile(target, name);
      return existsSync(file) ? hashFile(file).sha256 === plain.sha256 : undefined;
    };
    let stored = rel;
    let present = matches(stored);
    if (present) result.unchanged++;
    if (present === false) {
      stored = `${rel}.conflict-${plain.sha256.slice(0, 8)}`;
      result.conflicts.push(rel);
      present = matches(stored);
      if (present === false) throw new AuthoringError(`conflict copy of ${rel} already differs`);
    }
    if (!present) {
      const dest = safeFile(target, stored);
      mkdirSync(dirname(dest), { recursive: true });
      copyFileSync(src, dest, constants.COPYFILE_EXCL);
      if (!matches(stored)) throw new AuthoringError(`copy of ${rel} failed verification`);
      result.copied++;
    }
    return { path: rel, ...plain, stored, storedSha256: plain.sha256 };
  });
  mkdirSync(target, { recursive: true });
  writeManifest(target, false, manifest);
  return result;
}

async function encryptedBackup(
  cache: string,
  target: string,
  files: string[],
  old: ManifestFile[] | undefined,
  result: BackupResult,
): Promise<BackupResult> {
  // Authenticate before mkdir, temporary writes, renames, or metadata changes.
  const created =
    !old && !existsSync(safeFile(target, "backup-key.json")) ? createKey() : undefined;
  const key = created?.key ?? readKey(target);
  mkdirSync(target, { recursive: true });
  if (created) writeJson(safeFile(target, "backup-key.json"), created.metadata);
  const known = new Map(old?.map((f) => [f.path, f]));
  const manifest = files.map((rel): ManifestFile => {
    const src = join(cache, rel);
    const plain = hashFile(src);
    const stored = `${rel}.enc`;
    const dest = safeFile(target, stored);
    const verify = (file: string) => {
      if (!holds(file, rel, key, plain))
        throw new AuthoringError(`encrypted copy of ${rel} failed verification`);
    };
    const present = existsSync(dest) ? hashFile(dest).sha256 : undefined;
    const prior = known.get(rel);
    if (present && prior?.sha256 === plain.sha256 && prior.storedSha256 === present) {
      verify(dest);
      result.unchanged++;
      return { ...prior, bytes: plain.bytes };
    }
    mkdirSync(dirname(dest), { recursive: true });
    let storedSha256 = "";
    replaceFile(dest, (tmp) => {
      encryptFile(src, tmp, rel, key);
      verify(tmp);
      storedSha256 = hashFile(tmp).sha256;
      if (!present) return;
      // Use the previous plaintext hash when known; unknown ciphertext is named by its stored hash.
      let previous = `${stored}.prev-${(prior?.sha256 ?? present).slice(0, 8)}`;
      if (existsSync(safeFile(target, previous))) previous += `-${randomBytes(8).toString("hex")}`;
      renameSync(dest, safeFile(target, previous));
      result.previous.push(previous);
    });
    result.copied++;
    return { path: rel, ...plain, stored, storedSha256 };
  });
  writeManifest(target, true, manifest);
  return result;
}

export async function verifyBackup(fromDir: string) {
  const root = physical(fromDir);
  const { encrypted, files } = readManifest(root);
  const key =
    encrypted && process.env.CANDEF_BACKUP_PASSPHRASE !== undefined ? readKey(root) : undefined;
  const missing: string[] = [];
  const corrupt: string[] = [];
  for (const f of files) {
    try {
      const file = safeFile(root, f.stored);
      if (!existsSync(file)) {
        missing.push(f.path);
        continue;
      }
      // Without the passphrase, only the stored bytes of an encrypted backup can be checked.
      const intact =
        hashFile(file).sha256 === f.storedSha256 &&
        ((encrypted && !key) || holds(file, f.path, key, f));
      if (!intact) corrupt.push(f.path);
    } catch {
      corrupt.push(f.path);
    }
  }
  const ok = !missing.length && !corrupt.length;
  return { files: files.length, ok, missing, corrupt, decrypted: !!key };
}

export async function restoreCache(fromDir: string, toDir: string, repoRoot: string) {
  const root = physical(fromDir);
  const target = physical(toDir);
  const repo = physical(repoRoot);
  // The exception must be the actual named research-cache, not another path resolving through a link.
  if (
    inside(target, repo) &&
    (resolve(toDir) !== resolve(repoRoot, "research-cache") ||
      target !== join(repo, "research-cache"))
  )
    throw new AuthoringError(
      "restore must be outside the repository, except its empty research-cache",
    );
  if (inside(target, root) || inside(root, target))
    throw new AuthoringError("restore must not overlap the backup");
  if (existsSync(target) && (!statSync(target).isDirectory() || readdirSync(target).length))
    throw new AuthoringError("restore destination must be empty or missing");
  const { encrypted, files } = readManifest(root);
  const key = encrypted ? readKey(root) : undefined;
  // Preflight all output paths before creating anything.
  for (const f of files) safeFile(target, f.path);
  mkdirSync(target, { recursive: true });
  const failed: string[] = [];
  for (const f of files) {
    try {
      const dest = safeFile(target, f.path);
      const src = safeFile(root, f.stored);
      if (hashFile(src).sha256 !== f.storedSha256) throw new Error();
      mkdirSync(dirname(dest), { recursive: true });
      replaceFile(dest, (tmp) => {
        writeNew(tmp, (write) => readPlain(src, f.path, key, write));
        if (!same(hashFile(tmp), f) || existsSync(dest)) throw new Error();
      });
    } catch {
      failed.push(f.path);
    }
  }
  return { restored: files.length - failed.length, failed };
}
