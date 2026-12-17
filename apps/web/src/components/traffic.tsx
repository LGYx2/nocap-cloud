import { useQuery } from "@tanstack/react-query";
import type { MonitorRange, TrafficReport } from "@nocap/shared";
import { trafficQuery } from "../queries";
import { LineChart } from "./chart";
import { ChartCard, percent } from "./metrics";

/** "456", "3.2", and "0" without a decimal. */
export const perMinute = (value: number) =>
  value === 0 || value >= 10 ? String(Math.round(value)) : value.toFixed(1);

const ms = (value: number) => `${Math.round(value)} ms`;
const share = (value: number) => (value === 0 ? "0%" : percent(value));

/** The charts of Traffic. The number on each card is for the whole range. */
export function TrafficCharts({ data, errors }: { data: TrafficReport; errors?: boolean }) {
  const { points, range } = data;
  return (
    <>
      <ChartCard title="Requests a minute" value={perMinute(data.requests)}>
        <LineChart
          label="Requests a minute"
          range={range}
          max={Math.max(1, ...points.map((p) => p.requests)) * 1.2}
          points={points.map((p) => ({ t: p.t, v: p.requests }))}
          format={perMinute}
        />
      </ChartCard>
      <ChartCard
        title="Response time, slowest 5%"
        value={data.slowest != null ? ms(data.slowest) : undefined}
      >
        <LineChart
          label="Response time, slowest 5%"
          range={range}
          empty="Nothing to time in these hours."
          points={points.flatMap((p) => (p.slowest != null ? [{ t: p.t, v: p.slowest }] : []))}
          format={ms}
        />
      </ChartCard>
      {errors ? (
        <ChartCard title="Requests with an error" value={share(data.errors)}>
          <LineChart
            label="Requests with an error"
            range={range}
            max={Math.max(2, ...points.map((p) => p.errors * 1.2))}
            points={points.map((p) => ({ t: p.t, v: p.errors }))}
            format={share}
          />
        </ChartCard>
      ) : null}
    </>
  );
}

export function AppTraffic({ app, range }: { app: string; range: MonitorRange }) {
  const { data } = useQuery(trafficQuery({ range, app }));
  return data ? <TrafficCharts data={data} /> : null;
}
