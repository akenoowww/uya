import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";
import { PlugsConnected, X } from "@phosphor-icons/react";
import { useShallow } from "zustand/react/shallow";
import { ProviderIcon } from "./ProviderIcon";
import { useTopModal, useWorkbench, useWorkbenchState } from "../workbenchContext";
import {
  raceModelAvailable, resolveLeadProvider, resolveModel, resolveRaceProviders, resolveTeamProviders, shortModelName,
} from "../workbenchStore";

const NATIVE_SWITCH_SUPPORTED = typeof HTMLInputElement !== "undefined" && "switch" in HTMLInputElement.prototype;
const NATIVE_CLOSEDBY_SUPPORTED = typeof HTMLDialogElement !== "undefined" && "closedBy" in HTMLDialogElement.prototype;

function isOutsideRect(clientX: number, clientY: number, rect: DOMRect): boolean {
  return clientX < rect.left || clientX > rect.right || clientY < rect.top || clientY > rect.bottom;
}

export function TeamModal({
  opened,
  race,
  target,
  onClose,
}: {
  opened: boolean;
  race?: boolean;
  target?: "team" | "race" | null;
  onClose: () => void;
}) {
  const isRace = target !== undefined ? target === "race" : Boolean(race);
  const { toggleTeamProvider, openProviders, setRaceProviders, setLeadProvider } = useWorkbench();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const pressedOutsideRef = useRef(false);
  const titleId = useId();
  const idPrefix = useId();
  useTopModal(opened);

  const { providers, teamProviderIds, leadProviderId, raceProviderIds, raceModels } = useWorkbenchState(useShallow((state) => ({
    providers: state.providers,
    teamProviderIds: state.teamProviderIds,
    leadProviderId: state.leadProviderId,
    raceProviderIds: state.raceProviderIds,
    raceModels: state.raceModels,
  })));
  const lead = resolveLeadProvider(providers, leadProviderId);
  const [selection, setSelection] = useState<string[] | null>(null);
  const [edits, setEdits] = useState<Record<string, string>>({});
  const models = { ...raceModels, ...edits };
  const selected = selection ?? resolveRaceProviders(providers, raceProviderIds).map((p) => p.id);

  const availableStructured = useMemo(
    () => providers.filter((provider) => provider.available && provider.structured),
    [providers],
  );
  const teamIds = useMemo(
    () => new Set(resolveTeamProviders(providers, teamProviderIds).map((p) => p.id)),
    [providers, teamProviderIds],
  );
  const activeTeamIds = useMemo(
    () => isRace ? new Set(selected.filter((id) => availableStructured.some((p) => p.id === id))) : teamIds,
    [isRace, selected, availableStructured, teamIds],
  );
  const firstFocusableIndex = useMemo(
    () => availableStructured.findIndex((provider) => {
      const inTeam = activeTeamIds.has(provider.id);
      const locked = isRace ? !inTeam && activeTeamIds.size >= 4 : inTeam && activeTeamIds.size <= 1;
      return !locked;
    }),
    [availableStructured, activeTeamIds, isRace],
  );
  const missing = isRace && availableStructured.some((p) => activeTeamIds.has(p.id) && !raceModelAvailable(p, models[p.id]));
  const validRace = !missing && activeTeamIds.size >= 2 && activeTeamIds.size <= 4;

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (opened) {
      if (!dialog.open) dialog.showModal();
    } else if (dialog.open) {
      dialog.close();
    }
    if (!opened) {
      setSelection(null);
      setEdits({});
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
        <h2 id={titleId} className="team-dialog-title">
          {isRace ? "Участники сравнения" : "Команда моделей"}
        </h2>
        <button
          type="button"
          className="team-dialog-close"
          aria-label="Закрыть"
          onClick={() => dialogRef.current?.close()}
        >
          <X size={16} aria-hidden="true" />
        </button>
      </header>

      <form
        method="dialog"
        className="team-dialog-form"
        onSubmit={(event) => {
          if (!isRace) return;
          if (!validRace) {
            event.preventDefault();
            return;
          }
          setRaceProviders([...activeTeamIds], models);
        }}
      >
        <p className="team-dialog-hint">
          {isRace
            ? "Выберите от двух до четырёх подключений и по одной модели для каждого. Все получат один запрос."
            : "Ведущая модель отвечает в чате и может обращаться к другим участникам."}
        </p>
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
            <legend className="visually-hidden">{isRace ? "Выбор участников" : "Модели в команде"}</legend>
            <div className="team-roster-list">
              {availableStructured.map((provider, index) => {
                const inTeam = activeTeamIds.has(provider.id);
                const locked = isRace ? !inTeam && activeTeamIds.size >= 4 : inTeam && activeTeamIds.size <= 1;
                const inputId = `${idPrefix}-${provider.id}`;
                const defaultModel = shortModelName(resolveModel(provider, undefined) ?? provider.defaultModel);
                const selectedModel = models[provider.id] ?? "";
                const unavailable = !raceModelAvailable(provider, selectedModel);
                const choices = [...new Set(provider.models)].filter((item) => raceModelAvailable(provider, item));
                const chooseModel = isRace && inTeam && (choices.length > 0 || unavailable);
                return (
                  <div key={provider.id} className={`team-roster-row${locked ? " is-locked" : ""}`}>
                    <label htmlFor={inputId} className="team-roster-model">
                      <ProviderIcon providerId={provider.id} size={18} framed={false} />
                      <span className="team-roster-name">
                        {provider.name}
                        {isRace && !chooseModel && defaultModel && <small>{defaultModel}</small>}
                      </span>
                    </label>
                    {chooseModel && (
                      <select
                        className="team-roster-select"
                        aria-label={`Модель для ${provider.name}`}
                        value={selectedModel}
                        title={selectedModel || defaultModel || "Авто"}
                        aria-invalid={unavailable}
                        onChange={(event) => {
                          const model = event.currentTarget.value;
                          setEdits((prev) => ({ ...prev, [provider.id]: model }));
                        }}
                      >
                        <option value="">{defaultModel ? `Авто · ${defaultModel}` : "Авто"}</option>
                        {unavailable && <option value={selectedModel} disabled>Недоступна · {selectedModel}</option>}
                        {choices.map((model) => <option value={model} key={model}>{model}</option>)}
                      </select>
                    )}
                    {!isRace && inTeam && (provider.id === lead?.id
                      ? <span className="team-lead">Ведущая</span>
                      : (
                        <button type="button" className="team-lead" onClick={() => setLeadProvider(provider.id)}>
                          Назначить ведущей
                        </button>
                      ))}
                    <input
                      id={inputId}
                      name="teamProviders"
                      value={provider.id}
                      type="checkbox"
                      className="team-switch"
                      checked={inTeam}
                      disabled={locked}
                      autoFocus={index === firstFocusableIndex}
                      role={NATIVE_SWITCH_SUPPORTED ? undefined : "switch"}
                      data-switch-fallback={NATIVE_SWITCH_SUPPORTED ? undefined : "true"}
                      {...({ switch: "" } as Record<string, string>)}
                      onChange={() => {
                        if (!isRace) {
                          toggleTeamProvider(provider.id);
                          return;
                        }
                        const ids = [...activeTeamIds];
                        setSelection(inTeam ? ids.filter((id) => id !== provider.id) : [...ids, provider.id]);
                      }}
                    />
                  </div>
                );
              })}
            </div>
          </fieldset>
        )}

        {missing && (
          <p role="alert" className="team-dialog-hint team-roster-error">
            Выбранная модель недоступна. Укажите другую или выберите «Авто».
          </p>
        )}
        <footer className="team-dialog-footer">
          <button
            type="button"
            className="team-dialog-secondary"
            onClick={() => {
              dialogRef.current?.close();
              openProviders();
            }}
          >
            <PlugsConnected size={15} aria-hidden="true" />
            Подключения
          </button>
          <button
            type="submit"
            value="done"
            disabled={isRace && !validRace}
            className="team-dialog-done"
            autoFocus={availableStructured.length > 0 && firstFocusableIndex === -1}
          >
            {isRace ? `Готово · ${activeTeamIds.size}/4` : "Готово"}
          </button>
        </footer>
      </form>
    </dialog>
  );
}
