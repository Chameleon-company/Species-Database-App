import { useLanguage } from "../useLanguage";
import LoadError from "../shared/ui/LoadError";

/** Error page of a route. Retry reloads the document, because only a new `index.html` names the new chunks. */
export default function PageFailed() {
  const { t } = useLanguage();

  return (
    <div className="px-4 py-7 sm:px-9">
      <LoadError onRetry={() => window.location.reload()}>{t("somethingWentWrong")}</LoadError>
    </div>
  );
}
