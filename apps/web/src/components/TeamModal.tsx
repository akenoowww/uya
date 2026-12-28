import { useEffect, useId, useMemo, useRef } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";
import { PlugsConnected, X } from "@phosphor-icons/react";
import { useShallow } from "zustand/react/shallow";
import { ProviderIcon } from "./ProviderIcon";
import { useWorkbench, useWorkbenchState } from "../workbenchContext";
import { resolveTeamProviders } from "../workbenchStore";

const NATIVE_SWITCH_SUPPORTED = typeof HTMLInputElement !== "undefined" && "switch" in HTMLInputElement.prototype;
const NATIVE_CLOSEDBY_SUPPORTED = typeof HTMLDialogElement !== "undefined" && "closedBy" in HTMLDialogElement.prototype;

function isOutsideRect(clientX: number, clientY: number, rect: DOMRect): boolean {
  return clientX < rect.left || clientX > rect.right || clientY < rect.top || clientY > rect.bottom;
}

export function TeamModal({ opened, onClose }: { opened: boolean; onClose: () => void }) {
  const { toggleTeamProvider, openProviders } = useWorkbench();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const pressedOutsideRef = useRef(false);
  const titleId = useId();
  const idPrefix = useId();

  const { providers, teamProviderIds } = useWorkbenchState(useShallow((state) => ({
    providers: state.providers,
    teamProviderIds: state.teamProviderIds,
  })));

  const availableStructured = useMemo(
    () => providers.filter((provider) => provider.available && provider.structured),
    [providers],
  );
  const activeTeamIds = useMemo(
    () => new Set(resolveTeamProviders(providers, teamProviderIds).map((p) => p.id)),
    [providers, teamProviderIds],
  );
  const firstFocusableIndex = useMemo(
    () => availableStructured.findIndex((provider) => {
      const inTeam = activeTeamIds.has(provider.id);
      const isLastEnabled = inTeam && activeTeamIds.size <= 1;
      return !isLastEnabled;
    }),
    [availableStructured, activeTeamIds],
  );

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (opened) {
      if (!dialog.open) dialog.showModal();
    } else if (dialog.open) {
      dialog.close();
    }
  }, [opened]);

  function handlePointerDown(event: ReactPointerEvent<HTMLDialogElement>) {
    if (NATIVE_CLOSEDBY_SUPPORTED || !dialogRef.current) return;
    pressedOutsideRef.current = isOutsideRect(
      event.clientX,
      event.clientY,
      dialogRef.current.getBoundingClientRect(),
    );
  }

  function handlePointerUp(event: ReactPointerEvent<HTMLDialogElement>) {
    if (NATIVE_CLOSEDBY_SUPPORTED || !dialogRef.current || !pressedOutsideRef.current) return;
    pressedOutsideRef.current = false;
    if (isOutsideRect(event.clientX, event.clientY, dialogRef.current.getBoundingClientRect())) {
      dialogRef.current.close();
    }
  }

  function handleDialogClose() {
    if (dialogRef.current) dialogRef.current.returnValue = "";
    if (opened) onClose();
  }

  return (
    <dialog
      ref={dialogRef}
      className="team-dialog"
      aria-labelledby={titleId}
      {...({ closedby: "any" } as Record<string, string>)}
      onClose={handleDialogClose}
      onPointerDown={handlePointerDown}
      onPointerUp={handlePointerUp}
    >
      <header className="team-dialog-header">
        <h2 id={titleId} className="team-dialog-title">Команда моделей</h2>
        <button
          type="button"
          className="team-dialog-close"
          aria-label="Закрыть"
          onClick={() => dialogRef.current?.close()}
        >
          <X size={16} aria-hidden="true" />
        </button>
      </header>

      <form method="dialog" className="team-dialog-form">
        {availableStructured.length === 0 ? (
          <div className="team-dialog-empty">
            <p>Нет подключённых моделей.</p>
            <button
              type="button"
              className="team-dialog-secondary"
              autoFocus
              onClick={() => {
                dialogRef.current?.close();
                openProviders();
              }}
            >
              <PlugsConnected size={14} aria-hidden="true" />
              Подключить
            </button>
          </div>
        ) : (
          <fieldset className="team-roster-fieldset">
            <legend className="visually-hidden">Модели в команде</legend>
            <div className="team-roster-list">
              {availableStructured.map((provider, index) => {
                const inTeam = activeTeamIds.has(provider.id);
                const isLastEnabled = inTeam && activeTeamIds.size <= 1;
                const inputId = `${idPrefix}-${provider.id}`;
                return (
                  <label
                    key={provider.id}
                    htmlFor={inputId}
                    className={`team-roster-row${isLastEnabled ? " is-locked" : ""}`}
                  >
                    <span className="team-roster-model">
                      <ProviderIcon providerId={provider.id} size={18} framed={false} />
                      <span className="team-roster-name">{provider.name}</span>
                    </span>
                    <input
                      id={inputId}
                      name="teamProviders"
                      value={provider.id}
                      type="checkbox"
                      className="team-switch"
                      checked={inTeam}
                      disabled={isLastEnabled}
                      autoFocus={index === firstFocusableIndex}
                      role={NATIVE_SWITCH_SUPPORTED ? undefined : "switch"}
                      data-switch-fallback={NATIVE_SWITCH_SUPPORTED ? undefined : "true"}
                      {...({ switch: "" } as Record<string, string>)}
                      onChange={() => toggleTeamProvider(provider.id)}
                    />
                  </label>
                );
              })}
            </div>
          </fieldset>
        )}

        <footer className="team-dialog-footer">
          <button
            type="submit"
            value="done"
            className="team-dialog-done"
            autoFocus={availableStructured.length > 0 && firstFocusableIndex === -1}
          >
            Готово
          </button>
        </footer>
      </form>
    </dialog>
  );
}
