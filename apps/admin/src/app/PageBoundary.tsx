import { Component, type ErrorInfo, type ReactNode } from "react";
import { useLocation } from "react-router-dom";
import { useLanguage } from "../useLanguage";
import LoadError from "../shared/ui/LoadError";

function PageFailed() {
  const { t } = useLanguage();

  return (
    <div className="px-4 py-7 sm:px-9">
      <LoadError onRetry={() => window.location.reload()}>{t("somethingWentWrong")}</LoadError>
    </div>
  );
}

type CatchProps = { pathname: string; children: ReactNode };

class Catch extends Component<CatchProps, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error(error, info.componentStack);
  }

  componentDidUpdate(previous: CatchProps) {
    if (this.state.failed && previous.pathname !== this.props.pathname) this.setState({ failed: false });
  }

  render() {
    return this.state.failed ? <PageFailed /> : this.props.children;
  }
}

/**
 * Error boundary for a page whose JavaScript failed to load, or that threw while it rendered.
 * Retry reloads the document: `lazy` keeps a failed import for good, and after a deploy only a
 * fresh `index.html` names the new chunks. A new path clears the error.
 */
export default function PageBoundary({ children }: { children: ReactNode }) {
  const { pathname } = useLocation();
  return <Catch pathname={pathname}>{children}</Catch>;
}
