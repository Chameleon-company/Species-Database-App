import { useLanguage } from "../../useLanguage";

/**
 * The loading skeleton that `index.html` shows before React starts, in `#page-skeleton`.
 * Announces the loading text. Renders nothing visible when that element is missing.
 */
export default function PageSkeleton() {
  const { t } = useLanguage();
  const markup = document.getElementById("page-skeleton")?.innerHTML ?? "";

  return <div role="status" aria-label={t("loading")} dangerouslySetInnerHTML={{ __html: markup }} />;
}
