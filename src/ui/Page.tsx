import { useEffect, type ReactNode } from "react";

/** A titled part of a page; `id` is for links to it. */
export const Section = ({
  id,
  title,
  children,
}: {
  id?: string;
  title: string;
  children: ReactNode;
}) => (
  <section id={id}>
    <h2>{title}</h2>
    {children}
  </section>
);

/**
 * Scrolling content page. The scroll container is keyboard-focusable and labelled, so keyboard
 * users can scroll pages that have few focusable elements (axe: scrollable-region-focusable).
 */
export function Page({
  label,
  className,
  children,
}: {
  label: string;
  className?: string;
  children: ReactNode;
}) {
  useEffect(() => {
    document.title = `${label} | CANDEF`;
  }, [label]);
  // A shared link to a section ("#sources"): the browser looked for it before the data arrived.
  useEffect(() => {
    document.getElementById(window.location.hash.slice(1))?.scrollIntoView();
  }, []);
  return (
    <div className="page" tabIndex={0} role="region" aria-label={label}>
      <div className={className ? `page-inner ${className}` : "page-inner"}>{children}</div>
    </div>
  );
}
