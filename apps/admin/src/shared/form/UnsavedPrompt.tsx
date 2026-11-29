import { useEffect, useEffectEvent, useState } from "react";
import { useRouter } from "@tanstack/react-router";
import ConfirmDialog from "../ui/ConfirmDialog";
import { useLanguage } from "../../useLanguage";
import { blockUnsaved } from "./blockUnsaved";

/** Asks before a navigation drops unsaved input. `isDirty` is read at the time of the navigation. */
export default function UnsavedPrompt({ isDirty }: { isDirty: () => boolean }) {
  const { t } = useLanguage();
  const { history } = useRouter();
  const [leave, setLeave] = useState<(() => void) | null>(null);
  const dirty = useEffectEvent(isDirty);

  useEffect(() => blockUnsaved(history, () => dirty(), (leave) => setLeave(() => leave)), [history]);

  return (
    <ConfirmDialog
      open={leave !== null}
      title={t("leaveWithoutSaving")}
      confirmLabel={t("leave")}
      onConfirm={() => {
        setLeave(null);
        leave?.();
      }}
      onClose={() => setLeave(null)}
    >
      {t("changesNotSaved")}
    </ConfirmDialog>
  );
}
