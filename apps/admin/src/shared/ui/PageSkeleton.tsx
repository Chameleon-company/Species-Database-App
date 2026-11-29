import { hasAdminSession } from "../api/adminSession";
import { useLanguage } from "../../useLanguage";
import { PageSkeletonBars } from "./PageSkeletonBars";

/** `PageSkeletonBars` with the loading text for a screen reader. Empty without an admin session. */
export default function PageSkeleton() {
  const { t } = useLanguage();
  if (!hasAdminSession()) return null;

  return (
    <div role="status" aria-label={t("loading")}>
      <PageSkeletonBars />
    </div>
  );
}
