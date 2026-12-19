import { clinicDay } from "../lib/dateFilter";

const zone = "Asia/Baghdad";
const dateFormat = new Intl.DateTimeFormat("en-GB", { timeZone: zone, day: "2-digit", month: "short", year: "numeric" });
const weekdayFormat = new Intl.DateTimeFormat("en-GB", { timeZone: zone, weekday: "short" });
const clockFormat = new Intl.DateTimeFormat("en-GB", {
  timeZone: zone, hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});

export function ReceivedStamp({ iso }: { iso: string }) {
  const received = new Date(iso);
  const now = new Date();
  const day = clinicDay(received);
  const date = dateFormat.format(received);
  const time = clockFormat.format(received);
  const label = day === clinicDay(now) ? "Today"
    : day === clinicDay(new Date(now.getTime() - 86_400_000)) ? "Yesterday" : date;
  return (
    <time dateTime={iso} title={`${weekdayFormat.format(received)}, ${date} · ${time}`}>
      <span className="block font-semibold text-slate-800 dark:text-slate-200">{label}</span>
      <span className="block text-slate-500 dark:text-slate-400">{time}</span>
    </time>
  );
}
