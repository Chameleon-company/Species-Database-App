import { PageSkeletonBars } from "../shared/ui/PageSkeletonBars";

/** The skeleton in the built page. `sessionScript` hides it for a signed-out visitor. */
export default function ShellSkeleton() {
  return (
    <div className="in-[.signed-out]:hidden">
      <PageSkeletonBars />
    </div>
  );
}
