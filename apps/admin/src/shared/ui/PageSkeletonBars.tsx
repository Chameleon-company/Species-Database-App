const ROWS = 5;

/** The shapes of a loading list page. Has no hook and no text. The build renders it into `index.html`. */
export function PageSkeletonBars() {
  return (
    <div className="px-4 py-7 sm:px-9">
      <div className="mb-2 h-1 w-9 rounded-full bg-linear-to-r from-primary to-brand-accent" />
      <div className="mb-6 h-8 w-48 animate-pulse rounded-md bg-brand-chip" />
      <div className="overflow-hidden rounded-2xl border bg-card shadow-card">
        <div className="h-12 animate-pulse bg-muted" />
        {Array.from({ length: ROWS }, (_, row) => (
          <div key={row} className="flex items-center gap-6 border-t border-brand-line px-3 py-4.5">
            <div className="h-4 w-8 animate-pulse rounded-md bg-accent" />
            <div className="h-4 flex-1 animate-pulse rounded-md bg-accent" />
            <div className="h-4 flex-1 animate-pulse rounded-md bg-accent max-sm:hidden" />
            <div className="h-4 w-24 animate-pulse rounded-md bg-accent" />
          </div>
        ))}
      </div>
    </div>
  );
}
