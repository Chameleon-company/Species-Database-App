/**
 * The loading skeleton that `index.html` shows before React starts, in `#page-skeleton`.
 * Renders nothing when that element is missing.
 */
export default function PageSkeleton() {
  return <div dangerouslySetInnerHTML={{ __html: document.getElementById("page-skeleton")?.innerHTML ?? "" }} />;
}
