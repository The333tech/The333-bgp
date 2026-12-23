import { providerDataStatus, providerDataTime, providerSelectionText, type ServiceProvider } from "./serviceStatusLogic";
import { formatDate, formatDurationSeconds } from "../lib/format";

export function ProviderDataDetails({ provider }: { provider: ServiceProvider }) {
  const status = providerDataStatus(provider);
  const selection = providerSelectionText(provider);
  const dataTime = providerDataTime(provider);
  const age = dataTime.oldest ? Math.floor((Date.now() - Date.parse(dataTime.oldest)) / 1000) : null;

  return (
    <div className="service-provider-data">
      <div className="service-provider-status-row">
        <span className={`pill tiny ${status.tone}`} title={status.text}>{status.label}</span>
        {selection && <span>{selection}</span>}
      </div>
      {dataTime.oldest && (
        <span title="Самая ранняя подтверждённая дата получения данных, включая вложенные списки и сохранённые DNS-адреса.">
          {dataTime.incomplete ? "Часть данных от" : "Данные от"} {formatDate(dataTime.oldest)}
          {age !== null && ` · ${age < 0 ? "проверьте время на сервере" : `${formatDurationSeconds(age)} назад`}`}
        </span>
      )}
      {dataTime.incomplete && <span>Время получения части данных неизвестно.</span>}
    </div>
  );
}
