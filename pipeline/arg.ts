/** The value after `--name` on this process's command line. */
export function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : undefined;
}

/** Stops at an option that is unknown or has no value: a typo must never build the default instead. */
export function checkOptions(...known: string[]): void {
  const given = process.argv.slice(2);
  for (let i = 0; i < given.length; i += 2) {
    const name = given[i]!;
    const hasValue = given[i + 1] !== undefined && !given[i + 1]!.startsWith("--");
    if (known.includes(name) && hasValue) continue;
    console.error(
      known.includes(name)
        ? `${name} requires a value`
        : `unknown option ${name}; the options are ${known.join(", ")} (each followed by its value)`,
    );
    process.exit(1);
  }
}
