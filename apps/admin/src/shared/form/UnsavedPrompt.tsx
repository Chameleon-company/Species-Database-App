import { useEffect, useEffectEvent, useState } from "react";
import { useRouter } from "@tanstack/react-router";
import ConfirmDialog from "../ui/ConfirmDialog";
import { useLanguage } from "../../useLanguage";

const IGNORE_BLOCKER = { ignoreBlocker: true };

/**
 * Asks before a navigation to another path drops unsaved input. The browser asks before it closes
 * or reloads the page. A navigation with `ignoreBlocker` passes both. `isDirty` is read at the time
 * of the navigation. The address bar keeps the current path while the question is open. See
 * ./UNSAVED.md.
 */
export default function UnsavedPrompt({ isDirty }: { isDirty: () => boolean }) {
  const { t } = useLanguage();
  const { history } = useRouter();
  const [leave, setLeave] = useState<(() => void) | null>(null);
  const dirty = useEffectEvent(isDirty);

  useEffect(() => {
    const { pathname } = history.location;
    const unsaved = () => history.location.pathname === pathname && dirty();

    return history.block({
      enableBeforeUnload: unsaved,
      blockerFn: ({ action, currentLocation, nextLocation }) => {
        if (nextLocation.pathname === pathname || !unsaved()) return false;
        const steps = nextLocation.state.__TSR_index - currentLocation.state.__TSR_index;
        setLeave(() => () => {
          if (action === "PUSH") history.push(nextLocation.href, nextLocation.state, IGNORE_BLOCKER);
          else if (action === "REPLACE") history.replace(nextLocation.href, nextLocation.state, IGNORE_BLOCKER);
          else history.go(steps, IGNORE_BLOCKER);
        });
        return true;
      },
    });
  }, [history]);

  return (
    <ConfirmDialog
      open={leave !== null}
      title={t("leaveWithoutSaving")}
      confirmLabel={t("leave")}
      onConfirm={() => leave?.()}
      onClose={() => setLeave(null)}
    >
      {t("changesNotSaved")}
    </ConfirmDialog>
  );
}
