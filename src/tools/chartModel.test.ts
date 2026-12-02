import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { buildChartModel, chartCellText, type ChartSpec } from "./chartModel";

const NativeNumberFormat = Intl.NumberFormat;

beforeAll(() => {
  vi.spyOn(Intl, "NumberFormat").mockImplementation(function (
    locales?: Intl.LocalesArgument,
    options?: Intl.NumberFormatOptions
  ) {
    return new NativeNumberFormat(locales ?? "en-US", options);
  } as unknown as typeof Intl.NumberFormat);
});

afterAll(() => {
  vi.mocked(Intl.NumberFormat).mockRestore();
});

const MINUS = String.fromCharCode(0x2212);
const EN_DASH = String.fromCharCode(0x2013);

const SOL: ChartSpec = {
  chartType: "line",
  title: "SOL daily closes (USD)",
  data: [
    { day: "Mon", close: 139.2 },
    { day: "Tue", close: 141.5 },
    { day: "Wed", close: 140.8 },
    { day: "Thu", close: 144.1 },
    { day: "Fri", close: 143.6 },
  ],
  dataKeys: ["close"],
  xAxisKey: "day",
  valueFormat: "currency",
  currency: "USD",
};

describe("buildChartModel", () => {
  it("fits trend-chart ticks to the data on round steps", () => {
    const model = buildChartModel(SOL);

    expect(model.yTicks).toEqual([138, 140, 142, 144, 146]);
    expect(model.yDomain).toEqual([138, 146]);
    expect(model.yTicks!.map(model.formatters.tick)).toEqual([
      "$138",
      "$140",
      "$142",
      "$144",
      "$146",
    ]);
  });

  it("leaves bar charts on the renderer's zero-based axis", () => {
    const model = buildChartModel({ ...SOL, chartType: "bar" });

    expect(model.yTicks).toBeUndefined();
    expect(model.yDomain).toBeUndefined();
    expect(model.trend).toBeUndefined();
  });

  it("summarizes a single trend series with value, signed change and compared range", () => {
    expect(buildChartModel(SOL).trend).toEqual({
      value: "$143.60",
      change: "+$4.40 (+3.16%)",
      direction: "up",
      range: `Mon ${EN_DASH} Fri`,
    });

    const falling = buildChartModel({
      ...SOL,
      data: [
        { day: "Mon" },
        { day: "Tue", close: 150 },
        { day: "Wed", close: 135 },
        { day: "Thu" },
      ],
    });
    expect(falling.trend).toEqual({
      value: "$135.00",
      change: `${MINUS}$15.00 (${MINUS}10%)`,
      direction: "down",
      range: `Tue ${EN_DASH} Wed`,
    });
  });

  it("falls back to the series label as the title when a trend headline shows", () => {
    expect(buildChartModel({ ...SOL, title: undefined }).title).toBe("Close");
    expect(buildChartModel({ ...SOL, chartType: "bar", title: undefined }).title).toBeUndefined();
  });

  it("formats percent series with small values and point changes intact", () => {
    const model = buildChartModel({
      chartType: "line",
      data: [
        { t: "a", rate: 0.001 },
        { t: "b", rate: 0.003 },
      ],
      dataKeys: ["rate"],
      xAxisKey: "t",
      valueFormat: "percent",
    });

    expect(model.trend?.value).toBe("0.003%");
    expect(model.trend?.change).toBe("+0.002 pts");
  });

  it("keeps tick labels distinct on tight ranges and terminates on unsteppable values", () => {
    const tight = buildChartModel({
      chartType: "line",
      data: [
        { t: "a", v: 1000000900 },
        { t: "b", v: 1000001100 },
      ],
      dataKeys: ["v"],
      xAxisKey: "t",
    });
    const labels = tight.yTicks!.map(tight.formatters.tick);
    expect(new Set(labels).size).toBe(labels.length);

    const huge = buildChartModel({
      chartType: "line",
      data: [
        { t: "a", v: 10000000000000000 },
        { t: "b", v: 10000000000000002 },
      ],
      dataKeys: ["v"],
      xAxisKey: "t",
    });
    expect((huge.yTicks ?? []).length).toBeLessThanOrEqual(9);
  });

  it("dots and straight segments for short series, monotone curves for long ones", () => {
    expect(buildChartModel(SOL)).toMatchObject({ showDots: true, curve: "linear" });

    const long = buildChartModel({
      ...SOL,
      data: Array.from({ length: 30 }, (_, i) => ({ day: `D${i}`, close: 100 + i })),
    });
    expect(long).toMatchObject({ showDots: false, curve: "monotone" });
  });

  it("sizes a bar chart's axis for the round ticks beyond its data", () => {
    const model = buildChartModel({
      chartType: "bar",
      data: [
        { asset: "RITUAL", change: 962.4 },
        { asset: "ETH", change: -2.1 },
      ],
      dataKeys: ["change"],
      xAxisKey: "asset",
      valueFormat: "percent",
    });

    expect(model.longestTickLength).toBeGreaterThanOrEqual(model.formatters.tick(1000).length);
  });

  it("labels a single series of bars only while every label fits in one row", () => {
    const bars = (values: number[], format?: "currency" | "percent", keys = ["v"]) =>
      buildChartModel({
        chartType: "bar",
        data: values.map((v, i) =>
          Object.fromEntries([["name", `N${i}`], ...keys.map((k) => [k, v])])
        ),
        dataKeys: keys,
        xAxisKey: "name",
        valueFormat: format,
      }).labelBars;

    expect(bars([962.4, -2.1], "percent")).toBe(true);
    expect(bars([962.4, -2.1, 40.5, 12.25, 7.75, 3.5], "percent")).toBe(true);
    expect(bars([1669.02, 2253.29, 1980.4, 1745.1, 1801.33, 1690.5], "currency")).toBe(false);
    expect(bars([962.4, -2.1], "percent", ["a", "b"])).toBe(false);
    expect(buildChartModel(SOL).labelBars).toBe(false);
  });

  it("points each series' end marker at its last row that has a value", () => {
    const model = buildChartModel({
      chartType: "line",
      data: Array.from({ length: 30 }, (_, i) => ({
        day: `D${i}`,
        eth: 100 + i,
        ...(i < 29 ? { sol: 50 + i } : {}),
      })),
      dataKeys: ["eth", "sol"],
      xAxisKey: "day",
    });

    expect(model.endIndexes).toEqual({ eth: 29, sol: 28 });
  });

  it("totals the first series for pie charts and keys its labels by name", () => {
    const model = buildChartModel({
      chartType: "pie",
      data: [
        { asset: "BTC", value: 42000, extra: 1 },
        { asset: "ETH", value: 18000, extra: 1 },
      ],
      dataKeys: ["value", "extra"],
      xAxisKey: "asset",
      valueFormat: "currency",
    });

    expect(model.plottedKeys).toEqual(["value"]);
    expect(model.labelKey).toBe("asset");
    expect(model.formatters.value(model.total)).toBe("$60,000.00");
  });

  it("flags negative values so renderers can square bar ends", () => {
    const model = buildChartModel({
      chartType: "bar",
      data: [
        { d: "Tue", change: 1.07 },
        { d: "Wed", change: -0.64 },
      ],
      dataKeys: ["change"],
      xAxisKey: "d",
    });

    expect(model.hasNegative).toBe(true);
  });
});

describe("chartCellText", () => {
  it("renders primitives and blanks anything else", () => {
    expect(chartCellText("Mon")).toBe("Mon");
    expect(chartCellText(0)).toBe("0");
    expect(chartCellText({ text: "Mon" })).toBe("");
    expect(chartCellText(undefined)).toBe("");
  });
});
