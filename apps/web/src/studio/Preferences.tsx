import { useState } from "react";
import { Alert, NativeSelect, Switch } from "@mantine/core";
import { Bell, ClockCounterClockwise, Microphone } from "@phosphor-icons/react";
import { languages, setPreferences, type Preferences } from "./runtime";
import { speechRecognition } from "./VoiceInput";

export function Settings({ prefs, onChange }: { prefs: Preferences; onChange: (prefs: Preferences) => void }) {
  const [error, setError] = useState("");
  const [permission, setPermission] = useState(typeof Notification !== "undefined" ? Notification.permission : "denied");
  function update(next: Partial<Preferences>) {
    try {
      const value = { ...prefs, ...next };
      setPreferences(value);
      onChange(value);
      setError("");
    } catch { setError("Не удалось сохранить настройку на устройстве."); }
  }
  async function toggle(enabled: boolean) {
    update({ alerts: enabled });
    if (enabled && typeof Notification !== "undefined" && Notification.permission === "default") {
      try { setPermission(await Notification.requestPermission()); }
      catch { setPermission("denied"); }
    }
  }
  return <section className="us-page">
    <header className="us-head"><div><h2>Настройки студии</h2><p>Применяются ко всем проектам на этом устройстве.</p></div></header>
    <div className="us-scroll">
      {error && <Alert color="red" variant="light" radius="md" role="alert">{error}</Alert>}
      <div className="us-option"><ClockCounterClockwise size={23} weight="duotone" />
        <div><h3>Восстанавливать сессию</h3><p>Открывать последнюю папку и чат из недавних при старте Uya. Команды и агенты остаются остановленными. Черновики не сохраняются.</p></div>
        <Switch aria-label="Восстанавливать сессию" checked={prefs.restore} onChange={(e) => update({ restore: e.currentTarget.checked })} />
      </div>
      <div className="us-option"><Bell size={23} weight="duotone" />
        <div><h3>Уведомления об агентах</h3><p>Сообщать о завершении и запросах подтверждения в открытом проекте, пока Uya работает.
          {prefs.alerts && (permission === "granted" ? " В фоне включены системные уведомления." : " Сейчас доступны только сообщения внутри Uya.")}</p></div>
        <Switch aria-label="Уведомления об агентах" checked={prefs.alerts} onChange={(e) => void toggle(e.currentTarget.checked)} />
      </div>
      <div className="us-option"><Microphone size={23} weight="duotone" />
        <div><h3>Язык диктовки</h3><p>{speechRecognition() ? "Микрофон включается кнопкой в чате. Распознавание может использовать облачные службы системы."
          : "Встроенное распознавание недоступно. Язык системной диктовки выбирается в настройках ОС."}</p></div>
        <NativeSelect aria-label="Язык диктовки" disabled={!speechRecognition()} value={prefs.language}
          data={Object.entries(languages).map(([value, label]) => ({ value, label }))}
          onChange={(e) => update({ language: e.currentTarget.value as Preferences["language"] })} />
      </div>
    </div>
  </section>;
}
