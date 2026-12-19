<script lang="ts">
  import { untrack } from "svelte";
  import { type DateRange } from "#lib/utils/date.js";
  import MdiCalendarMonthOutline from "@iconify-svelte/mdi/calendar-month-outline";
  import Select from "./Select.svelte";

  type RangeState = null | { start: Date; end: null } | DateRange;
  type Side = "start" | "end";
  type SegmentField = "year" | "month" | "day" | "hour" | "minute" | "second";

  interface ViewDate {
    month: number;
    year: number;
  }

  interface DatePreset {
    label: string;
    value: () => DateRange;
  }

  interface CalendarCell {
    day: number;
    month: number;
    year: number;
    isCurrentMonth: boolean;
  }

  interface Week {
    weekNumber: number;
    days: CalendarCell[];
  }

  interface Props {
    minDate?: Date | null;
    maxDate?: Date | null;
    selectedRange?: DateRange | null;
    showTime?: boolean;
  }

  let {
    minDate = null,
    maxDate = new Date(),
    selectedRange = $bindable(),
    showTime = $bindable(false),
  }: Props = $props();

  let hoverDate = $state<Date | null>(null);
  let datepickerEl = $state<HTMLDivElement | null>(null);

  const minYear = $derived(minDate ? minDate.getFullYear() : -Infinity);
  const maxYear = $derived(maxDate ? maxDate.getFullYear() : Infinity);

  const presets: DatePreset[] = [
    {
      label: "Last 24h",
      value: () => ({
        start: new Date(Date.now() - 24 * 3600 * 1000),
        end: new Date(),
      }),
    },
    {
      label: "Last Week",
      value: () => ({
        start: new Date(Date.now() - 7 * 24 * 3600 * 1000),
        end: new Date(),
      }),
    },
    {
      label: "Last Month",
      value: () => {
        const d = new Date();
        return {
          start: new Date(
            d.getFullYear(),
            d.getMonth() - 1,
            d.getDate(),
            d.getHours(),
            d.getMinutes(),
            d.getSeconds(),
          ),
          end: new Date(),
        };
      },
    },
    {
      label: "Last 30 Days",
      value: () => ({
        start: new Date(Date.now() - 30 * 24 * 3600 * 1000),
        end: new Date(),
      }),
    },
  ];

  let open = $state<boolean>(false);
  let range = $state<RangeState>(untrack(() => selectedRange ?? null));

  $effect(() => {
    selectedRange = range?.end ? range : null;
  });

  let view = $state<ViewDate>({
    month: untrack(
      () => selectedRange?.start.getMonth() ?? new Date().getMonth(),
    ),
    year: untrack(
      () => selectedRange?.start.getFullYear() ?? new Date().getFullYear(),
    ),
  });

  let mode = $state<"calendar" | "choose-month" | "choose-year">("calendar");

  $effect(() => {
    if (open) mode = "calendar";
  });

  // Draft buffer while typing directly into a segmented input
  let editingKey = $state<string | null>(null);
  let editingText = $state<string>("");

  // Track mounted input elements for Left/Right arrow focus switching
  const mainRefs: Record<string, HTMLInputElement | null> = {};
  const popupTimeRefs: Record<string, HTMLInputElement | null> = {};

  function registerRef(
    store: Record<string, HTMLInputElement | null>,
    key: string,
  ) {
    return (node: HTMLInputElement) => {
      store[key] = node;
      return () => {
        if (store[key] === node) store[key] = null;
      };
    };
  }

  const dateFields: SegmentField[] = ["year", "month", "day"];
  const timeFields: SegmentField[] = ["hour", "minute", "second"];
  const activeFields = $derived<SegmentField[]>(
    showTime ? [...dateFields, ...timeFields] : dateFields,
  );

  const mainOrder = $derived<string[]>([
    ...activeFields.map((f) => `start:${f}`),
    ...activeFields.map((f) => `end:${f}`),
  ]);

  const popupTimeOrder: string[] = [
    ...timeFields.map((f) => `start:${f}`),
    ...timeFields.map((f) => `end:${f}`),
  ];

  const fieldMeta: Record<
    SegmentField,
    {
      len: number;
      placeholder: string;
      label: string;
      min: number;
      max: number;
    }
  > = {
    year: { len: 4, placeholder: "YYYY", label: "year", min: 1, max: 9999 },
    month: { len: 2, placeholder: "MM", label: "month", min: 1, max: 12 },
    day: { len: 2, placeholder: "DD", label: "day", min: 1, max: 31 },
    hour: { len: 2, placeholder: "HH", label: "hour", min: 0, max: 23 },
    minute: { len: 2, placeholder: "MM", label: "minute", min: 0, max: 59 },
    second: { len: 2, placeholder: "SS", label: "second", min: 0, max: 59 },
  };

  const months = [
    "January",
    "February",
    "March",
    "April",
    "May",
    "June",
    "July",
    "August",
    "September",
    "October",
    "November",
    "December",
  ];
  const weekdays = ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"];

  function daysInMonth(m: number, y: number) {
    return new Date(y, m + 1, 0).getDate();
  }

  function getFirstDayOfMonth(m: number, y: number) {
    const day = new Date(y, m, 1).getDay();
    return (day + 6) % 7;
  }

  function stripTime(d: Date) {
    return new Date(d.getFullYear(), d.getMonth(), d.getDate());
  }

  function withTimeFrom(date: Date, source: Date | null, fallbackEnd = false) {
    if (source) {
      return new Date(
        date.getFullYear(),
        date.getMonth(),
        date.getDate(),
        source.getHours(),
        source.getMinutes(),
        source.getSeconds(),
      );
    }
    return fallbackEnd
      ? new Date(
          date.getFullYear(),
          date.getMonth(),
          date.getDate(),
          23,
          59,
          59,
        )
      : new Date(date.getFullYear(), date.getMonth(), date.getDate(), 0, 0, 0);
  }

  function clampToBounds(d: Date, keepTime = showTime) {
    let date = keepTime ? new Date(d.getTime()) : stripTime(d);
    const min = minDate ? (keepTime ? minDate : stripTime(minDate)) : null;
    const max = maxDate ? (keepTime ? maxDate : stripTime(maxDate)) : null;

    if (min && date < min) date = new Date(min.getTime());
    if (max && date > max) date = new Date(max.getTime());

    return date;
  }

  function getSideDate(side: Side): Date | null {
    if (!range) return null;
    return side === "start" ? range.start : range.end;
  }

  function getFieldValue(
    date: Date | null,
    field: SegmentField,
  ): number | null {
    if (!date) return null;
    switch (field) {
      case "year":
        return date.getFullYear();
      case "month":
        return date.getMonth() + 1;
      case "day":
        return date.getDate();
      case "hour":
        return date.getHours();
      case "minute":
        return date.getMinutes();
      case "second":
        return date.getSeconds();
    }
  }

  function getDisplayValue(
    scope: "main" | "popup",
    side: Side,
    field: SegmentField,
  ): string {
    const key = `${scope}:${side}:${field}`;
    if (editingKey === key) return editingText;

    const val = getFieldValue(getSideDate(side), field);
    if (val === null) return "";
    return String(val).padStart(fieldMeta[field].len, "0");
  }

  function seedDate(side: Side): Date {
    const existing = getSideDate(side);
    if (existing) return new Date(existing.getTime());

    if (side === "end" && range?.start) {
      const base = showTime
        ? withTimeFrom(range.start, null, true)
        : stripTime(range.start);
      return clampToBounds(base, showTime);
    }

    const now = new Date();
    const base = showTime
      ? withTimeFrom(now, side === "end" ? now : null, side === "end")
      : stripTime(now);
    return clampToBounds(base, showTime);
  }

  function applyComponentValue(
    side: Side,
    field: SegmentField,
    rawValue: number,
  ) {
    const base = seedDate(side);
    let y = base.getFullYear();
    let m = base.getMonth() + 1; // 1..12
    let d = base.getDate();
    let hh = base.getHours();
    let mm = base.getMinutes();
    let ss = base.getSeconds();

    switch (field) {
      case "year": {
        const lo = Number.isFinite(minYear) ? minYear : 1;
        const hi = Number.isFinite(maxYear) ? maxYear : 9999;
        y = Math.min(hi, Math.max(lo, rawValue));
        d = Math.min(d, daysInMonth(m - 1, y));
        break;
      }
      case "month": {
        m = Math.min(12, Math.max(1, rawValue));
        d = Math.min(d, daysInMonth(m - 1, y));
        break;
      }
      case "day": {
        const maxDay = daysInMonth(m - 1, y);
        d = Math.min(maxDay, Math.max(1, rawValue));
        break;
      }
      case "hour":
        hh = Math.min(23, Math.max(0, rawValue));
        break;
      case "minute":
        mm = Math.min(59, Math.max(0, rawValue));
        break;
      case "second":
        ss = Math.min(59, Math.max(0, rawValue));
        break;
    }

    commitSideDate(side, new Date(y, m - 1, d, hh, mm, ss));
  }

  function commitSideDate(side: Side, candidate: Date) {
    const next = clampToBounds(candidate, showTime);

    if (side === "start") {
      range = { start: next, end: range?.end ?? null };
      view.year = next.getFullYear();
      view.month = next.getMonth();
    } else {
      const start = range?.start ?? clampToBounds(next, showTime);
      range = { start, end: next };
    }
  }

  function stepComponent(side: Side, field: SegmentField, delta: number) {
    const next = seedDate(side);

    switch (field) {
      case "year": {
        const lo = Number.isFinite(minYear) ? minYear : 1;
        const hi = Number.isFinite(maxYear) ? maxYear : 9999;
        const targetYear = Math.min(
          hi,
          Math.max(lo, next.getFullYear() + delta),
        );
        const clampedDay = Math.min(
          next.getDate(),
          daysInMonth(next.getMonth(), targetYear),
        );
        next.setFullYear(targetYear, next.getMonth(), clampedDay);
        break;
      }
      case "month": {
        const totalMonths = next.getFullYear() * 12 + next.getMonth() + delta;
        const targetYear = Math.floor(totalMonths / 12);
        const targetMonth = ((totalMonths % 12) + 12) % 12;
        const clampedDay = Math.min(
          next.getDate(),
          daysInMonth(targetMonth, targetYear),
        );
        next.setFullYear(targetYear, targetMonth, clampedDay);
        break;
      }
      case "day":
        next.setDate(next.getDate() + delta);
        break;
      case "hour":
        next.setHours(next.getHours() + delta);
        break;
      case "minute":
        next.setMinutes(next.getMinutes() + delta);
        break;
      case "second":
        next.setSeconds(next.getSeconds() + delta);
        break;
    }

    commitSideDate(side, next);
  }

  function focusSegment(scope: "main" | "popup", index: number) {
    const order = scope === "main" ? mainOrder : popupTimeOrder;
    const store = scope === "main" ? mainRefs : popupTimeRefs;
    const clampedIndex = Math.max(0, Math.min(order.length - 1, index));
    const el = store[order[clampedIndex]];
    if (el) {
      el.focus();
      el.select();
    }
  }

  function handleSegmentKeydown(
    e: KeyboardEvent,
    scope: "main" | "popup",
    side: Side,
    field: SegmentField,
  ) {
    const order = scope === "main" ? mainOrder : popupTimeOrder;
    const shortKey = `${side}:${field}`;
    const fullKey = `${scope}:${shortKey}`;
    const idx = order.indexOf(shortKey);

    if (e.key === "ArrowLeft") {
      e.preventDefault();
      if (idx > 0) focusSegment(scope, idx - 1);
      return;
    }

    if (e.key === "ArrowRight") {
      e.preventDefault();
      if (idx < order.length - 1) focusSegment(scope, idx + 1);
      return;
    }

    if (e.key === "ArrowUp") {
      e.preventDefault();
      editingKey = null;
      editingText = "";
      stepComponent(side, field, 1);
      requestAnimationFrame(() =>
        (e.target as HTMLInputElement | null)?.select(),
      );
      return;
    }

    if (e.key === "ArrowDown") {
      e.preventDefault();
      editingKey = null;
      editingText = "";
      stepComponent(side, field, -1);
      requestAnimationFrame(() =>
        (e.target as HTMLInputElement | null)?.select(),
      );
      return;
    }

    if (e.key === "Backspace" && editingKey === fullKey && editingText === "") {
      if (idx > 0) {
        e.preventDefault();
        focusSegment(scope, idx - 1);
      }
    }
  }

  function handleSegmentInput(
    e: Event,
    scope: "main" | "popup",
    side: Side,
    field: SegmentField,
  ) {
    const el = e.currentTarget as HTMLInputElement;
    const meta = fieldMeta[field];
    const digits = el.value.replace(/\D/g, "").slice(0, meta.len);

    const shortKey = `${side}:${field}`;
    const fullKey = `${scope}:${shortKey}`;
    editingKey = fullKey;
    editingText = digits;
    el.value = digits;

    if (digits.length === 0) return;

    const num = Number(digits);
    const readyToCommit =
      field === "year" ? digits.length === 4 : digits.length === 2 || num > 0;

    if (readyToCommit) {
      applyComponentValue(side, field, num);
    }

    if (digits.length === meta.len) {
      editingKey = null;
      editingText = "";
      const order = scope === "main" ? mainOrder : popupTimeOrder;
      const idx = order.indexOf(shortKey);
      if (idx < order.length - 1) {
        focusSegment(scope, idx + 1);
      } else {
        el.value = getDisplayValue(scope, side, field);
      }
    }
  }

  function handleSegmentFocus(
    e: FocusEvent,
    scope: "main" | "popup",
    side: Side,
    field: SegmentField,
  ) {
    editingKey = null;
    editingText = "";
    const el = e.currentTarget as HTMLInputElement;
    el.value = getDisplayValue(scope, side, field);
    el.select();
  }

  function handleSegmentBlur(
    e: FocusEvent,
    scope: "main" | "popup",
    side: Side,
    field: SegmentField,
  ) {
    const fullKey = `${scope}:${side}:${field}`;
    if (editingKey === fullKey && editingText.length > 0) {
      applyComponentValue(side, field, Number(editingText));
    }
    editingKey = null;
    editingText = "";
    (e.currentTarget as HTMLInputElement).value = getDisplayValue(
      scope,
      side,
      field,
    );
  }

  function applyPreset(p: DatePreset) {
    const tempRange = p.value();

    range = {
      start: clampToBounds(tempRange.start, showTime),
      end: clampToBounds(tempRange.end, showTime),
    };
    view.year = range.start.getFullYear();
    view.month = range.start.getMonth();
    if (!showTime) open = false;
  }

  function handleSelectPreset(e: Event) {
    const value = (e.target as HTMLSelectElement).value;
    if (value === "") return;
    const index = Number(value);
    if (!isNaN(index)) applyPreset(presets[index]);
    (e.target as HTMLSelectElement).value = "";
  }

  function clearRange() {
    editingKey = null;
    editingText = "";
    range = null;
  }

  const canGoPrevMonth = $derived.by(() => {
    if (!minDate) return true;
    if (view.year > minYear) return true;
    return view.year === minYear && view.month > minDate.getMonth();
  });

  const canGoNextMonth = $derived.by(() => {
    if (!maxDate) return true;
    if (view.year < maxYear) return true;
    return view.year === maxYear && view.month < maxDate.getMonth();
  });

  function changeMonth(delta: number) {
    let newMonth = view.month + delta;
    let newYear = view.year;

    if (newMonth < 0) {
      newMonth = 11;
      newYear--;
    }
    if (newMonth > 11) {
      newMonth = 0;
      newYear++;
    }

    // Clamp to min/max year
    if (newYear < minYear) {
      newYear = minYear;
      newMonth = minDate!.getMonth();
    }
    if (newYear > maxYear) {
      newYear = maxYear;
      newMonth = maxDate!.getMonth();
    }

    // Clamp month in boundary years
    if (newYear === minYear && newMonth < minDate!.getMonth()) {
      newMonth = minDate!.getMonth();
    }
    if (newYear === maxYear && newMonth > maxDate!.getMonth()) {
      newMonth = maxDate!.getMonth();
    }

    view.year = newYear;
    view.month = newMonth;
  }

  const yearOptions = $derived(
    Array.from({ length: 21 }, (_, i) => view.year - 10 + i).filter(
      (y) => y >= minYear && y <= maxYear,
    ),
  );

  function getISOWeekNumber(date: Date) {
    const d = new Date(date.getFullYear(), date.getMonth(), date.getDate());
    d.setHours(0, 0, 0, 0);
    d.setDate(d.getDate() + 4 - (d.getDay() || 7));
    const yearStart = new Date(d.getFullYear(), 0, 1);
    const weekNo = Math.ceil(
      ((d.getTime() - yearStart.getTime()) / 86400000 + 1) / 7,
    );
    return weekNo;
  }

  function cellToDate(c: CalendarCell): Date {
    return stripTime(new Date(c.year, c.month, c.day));
  }

  function isDisabledCell(c: CalendarCell) {
    if (!c.isCurrentMonth) return true;
    const d = cellToDate(c);
    if (minDate && d < stripTime(minDate)) return true;
    if (maxDate && d > stripTime(maxDate)) return true;
    return false;
  }

  function clickDayCell(c: CalendarCell) {
    if (isDisabledCell(c)) return;

    const dayDate = cellToDate(c);

    if (!range || range.end) {
      const start = showTime
        ? clampToBounds(
            withTimeFrom(dayDate, range?.start ?? null, false),
            true,
          )
        : dayDate;
      range = { start, end: null };
    } else {
      const startDay = stripTime(range.start);
      if (dayDate >= startDay) {
        const end = showTime
          ? clampToBounds(withTimeFrom(dayDate, null, true), true)
          : dayDate;
        range = { start: range.start, end };
      } else {
        const newStart = showTime
          ? clampToBounds(withTimeFrom(dayDate, range.start, false), true)
          : dayDate;
        const newEnd = showTime
          ? clampToBounds(withTimeFrom(startDay, null, true), true)
          : startDay;
        range = { start: newStart, end: newEnd };
      }
      if (!showTime) open = false;
    }
  }

  const calendarWeeks = $derived.by(() => {
    const weeks: Week[] = [];

    const { year, month } = view;

    const firstDay = getFirstDayOfMonth(month, year);
    const daysThisMonth = daysInMonth(month, year);

    const prevMonth = month === 0 ? 11 : month - 1;
    const prevYear = month === 0 ? year - 1 : year;
    const daysPrevMonth = daysInMonth(prevMonth, prevYear);

    let dayCounter = 1 - firstDay;
    for (let w = 0; w < 6; w++) {
      const days: CalendarCell[] = [];

      for (let i = 0; i < 7; i++) {
        let displayDate: number;
        let cellMonth = month;
        let cellYear = year;

        if (dayCounter < 1) {
          displayDate = daysPrevMonth + dayCounter;
          cellMonth = prevMonth;
          cellYear = prevYear;
        } else if (dayCounter > daysThisMonth) {
          displayDate = dayCounter - daysThisMonth;
          cellMonth = month === 11 ? 0 : month + 1;
          cellYear = month === 11 ? year + 1 : year;
        } else {
          displayDate = dayCounter;
        }

        days.push({
          day: displayDate,
          month: cellMonth,
          year: cellYear,
          isCurrentMonth: cellMonth == month,
        });

        dayCounter++;
      }
      const weekNumber = getISOWeekNumber(
        new Date(days[0].year, days[0].month, days[0].day),
      );

      weeks.push({ weekNumber, days });
    }

    return weeks;
  });

  function isStartCell(c: CalendarCell) {
    if (!range) return false;
    const d = cellToDate(c);
    const start = stripTime(range.start);
    if (!range.end && hoverDate && hoverDate < start) {
      return d.getTime() === hoverDate.getTime();
    }
    return d.getTime() === start.getTime();
  }

  function isEndCell(c: CalendarCell) {
    if (!range) return false;
    const d = cellToDate(c);
    if (range.end) return d.getTime() === stripTime(range.end).getTime();
    if (hoverDate) {
      const start = stripTime(range.start);
      if (hoverDate > start) return d.getTime() === hoverDate.getTime();
      if (hoverDate < start) return d.getTime() === start.getTime();
    }
    return false;
  }

  function isInRangeCell(c: CalendarCell) {
    if (isDisabledCell(c) || !range) return false;
    const d = cellToDate(c);
    const start = stripTime(range.start);
    const end = range.end ? stripTime(range.end) : hoverDate;
    if (!end) return false;
    const from = start < end ? start : end;
    const to = start < end ? end : start;
    return d > from && d < to;
  }

  function repositionCalendar(node: HTMLElement) {
    function recheck() {
      node.style.left = "auto";
      node.style.right = "0";

      const rect = node.getBoundingClientRect();
      const containerRect = container?.getBoundingClientRect();

      if (rect.right > window.innerWidth) {
        node.style.left = "auto";
        node.style.right = "0";
      }

      if (containerRect && rect.left < containerRect.left) {
        node.style.left = "0";
        node.style.right = "auto";
      }
    }

    const container = node.closest(".datepicker")?.parentElement;
    const observer = new ResizeObserver(recheck);

    if (container) observer.observe(container);
    recheck();

    return () => observer.disconnect();
  }

  function handleWindowClick(e: MouseEvent) {
    if (!open || !datepickerEl) return;
    if (!datepickerEl.contains(e.target as Node)) {
      open = false;
    }
  }
</script>

<svelte:window onclick={handleWindowClick} />

<div class="datepicker" bind:this={datepickerEl}>
  <div class="segmented-input">
    <span class="floating-label">
      {showTime ? "Datetime interval" : "Date interval"}
    </span>

    <div class="segments">
      {#each ["start", "end"] as Side[] as side, sideIdx (side)}
        {#if sideIdx === 1}
          <span class="range-sep" aria-hidden="true">–</span>
        {/if}
        <span
          class="datetime-group"
          role="group"
          aria-label="{side === 'start' ? 'Start' : 'End'} {showTime
            ? 'datetime'
            : 'date'}"
        >
          {#each dateFields as field, fIdx (field)}
            {#if fIdx > 0}
              <span class="part-sep" aria-hidden="true">-</span>
            {/if}
            <input
              type="text"
              inputmode="numeric"
              class="segment"
              class:year={field === "year"}
              maxlength={fieldMeta[field].len}
              placeholder={fieldMeta[field].placeholder}
              aria-label="{side === 'start' ? 'Start' : 'End'} {fieldMeta[field]
                .label}"
              value={getDisplayValue("main", side, field)}
              {@attach registerRef(mainRefs, `${side}:${field}`)}
              onkeydown={(e) => handleSegmentKeydown(e, "main", side, field)}
              oninput={(e) => handleSegmentInput(e, "main", side, field)}
              onfocus={(e) => handleSegmentFocus(e, "main", side, field)}
              onblur={(e) => handleSegmentBlur(e, "main", side, field)}
            />
          {/each}

          {#if showTime}
            <span class="date-time-gap" aria-hidden="true"></span>
            {#each timeFields as field, tIdx (field)}
              {#if tIdx > 0}
                <span class="part-sep" aria-hidden="true">:</span>
              {/if}
              <input
                type="text"
                inputmode="numeric"
                class="segment"
                maxlength={fieldMeta[field].len}
                placeholder={fieldMeta[field].placeholder}
                aria-label="{side === 'start' ? 'Start' : 'End'} {fieldMeta[
                  field
                ].label}"
                value={getDisplayValue("main", side, field)}
                {@attach registerRef(mainRefs, `${side}:${field}`)}
                onkeydown={(e) => handleSegmentKeydown(e, "main", side, field)}
                oninput={(e) => handleSegmentInput(e, "main", side, field)}
                onfocus={(e) => handleSegmentFocus(e, "main", side, field)}
                onblur={(e) => handleSegmentBlur(e, "main", side, field)}
              />
            {/each}
          {/if}
        </span>
      {/each}
    </div>

    <div class="suffix">
      {#if range}
        <button
          type="button"
          class="clear"
          onclick={clearRange}
          aria-label="Clear range"
        >
          ✕
        </button>
      {/if}
      <button
        type="button"
        class="calendar-toggle"
        onclick={() => (open = !open)}
        aria-label="Toggle calendar"
      >
        <MdiCalendarMonthOutline width="1rem" />
      </button>
    </div>
  </div>

  {#if open}
    <div class="calendar-container" {@attach repositionCalendar}>
      <!-- presets dropdown -->
      <Select
        placeholder="Presets"
        options={presets.map((p, i) => ({ label: p.label, value: String(i) }))}
        onchange={handleSelectPreset}
      />

      <!-- header -->
      <div class="header">
        <div class="month-year">
          <button
            type="button"
            class="month-button"
            onclick={() => (mode = "choose-month")}
          >
            {months[view.month]}
          </button>
          <button
            type="button"
            class="year-button"
            onclick={() => (mode = "choose-year")}
          >
            {view.year}
          </button>
        </div>

        {#if mode === "calendar"}
          <div class="arrows">
            <button
              type="button"
              class="arrow-button"
              onclick={() => changeMonth(-1)}
              disabled={!canGoPrevMonth}
            >
              ◀
            </button>
            <button
              type="button"
              class="arrow-button"
              onclick={() => changeMonth(1)}
              disabled={!canGoNextMonth}
            >
              ▶
            </button>
          </div>
        {/if}
      </div>

      <!-- month picker -->
      {#if mode === "choose-month"}
        <div class="month-grid">
          {#each months as m, i}
            <button
              type="button"
              class="month-option"
              onclick={() => {
                view.month = i;
                mode = "calendar";
              }}
            >
              {m}
            </button>
          {/each}
        </div>
      {/if}

      <!-- year picker -->
      {#if mode === "choose-year"}
        <div class="year-grid">
          {#each yearOptions as y}
            <button
              type="button"
              class="year-option"
              onclick={() => {
                view.year = y;

                // clamp month if necessary
                if (view.year === minYear && view.month < minDate!.getMonth())
                  view.month = minDate!.getMonth();
                if (view.year === maxYear && view.month > maxDate!.getMonth())
                  view.month = maxDate!.getMonth();

                mode = "calendar";
              }}
            >
              {y}
            </button>
          {/each}
        </div>
      {/if}

      <!-- calendar -->
      {#if mode === "calendar"}
        <div
          class="calendar-grid"
          role="presentation"
          onmouseleave={() => (hoverDate = null)}
        >
          <!-- header row with week number label and weekdays -->
          <div class="calendar-header">
            <div class="week-number-header">Wk</div>
            {#each weekdays as day}
              <div class="weekday">{day}</div>
            {/each}
          </div>

          <!-- each week row with week number and days -->
          {#each calendarWeeks as week}
            <div class="week-row">
              <div class="week-number">{week.weekNumber}</div>
              {#each week.days as day}
                <button
                  type="button"
                  class="day"
                  class:start={isStartCell(day)}
                  class:end={isEndCell(day)}
                  class:in-range={isInRangeCell(day)}
                  class:other-month={!day.isCurrentMonth}
                  disabled={isDisabledCell(day)}
                  onclick={() => clickDayCell(day)}
                  onmouseenter={() => {
                    if (range && !range.end && !isDisabledCell(day)) {
                      hoverDate = cellToDate(day);
                    }
                  }}
                  aria-current={day.isCurrentMonth ? "date" : undefined}
                >
                  {day.day}
                </button>
              {/each}
            </div>
          {/each}
        </div>
      {/if}

      <!-- optional 24-hour time picker -->
      <div class="time-section">
        <label class="time-toggle">
          <input type="checkbox" bind:checked={showTime} />
          <span>24-hour time</span>
        </label>

        {#if showTime}
          <div class="time-rows">
            {#each ["start", "end"] as Side[] as side (side)}
              <div class="time-row">
                <span class="time-row-label">
                  {side === "start" ? "Start" : "End"}
                </span>
                <div class="time-inputs">
                  {#each timeFields as field, tIdx (field)}
                    {#if tIdx > 0}
                      <span class="part-sep" aria-hidden="true">:</span>
                    {/if}
                    <input
                      type="text"
                      inputmode="numeric"
                      class="segment"
                      maxlength={fieldMeta[field].len}
                      placeholder={fieldMeta[field].placeholder}
                      aria-label="{side === 'start'
                        ? 'Start'
                        : 'End'} {fieldMeta[field].label} (24h)"
                      value={getDisplayValue("popup", side, field)}
                      {@attach registerRef(popupTimeRefs, `${side}:${field}`)}
                      onkeydown={(e) =>
                        handleSegmentKeydown(e, "popup", side, field)}
                      oninput={(e) =>
                        handleSegmentInput(e, "popup", side, field)}
                      onfocus={(e) =>
                        handleSegmentFocus(e, "popup", side, field)}
                      onblur={(e) => handleSegmentBlur(e, "popup", side, field)}
                    />
                  {/each}
                </div>
              </div>
            {/each}
          </div>

          <button
            type="button"
            class="done-button"
            onclick={() => (open = false)}
          >
            Done
          </button>
        {/if}
      </div>
    </div>
  {/if}
</div>

<style>
  :root {
    --cell-size: 2rem;
  }

  .datepicker {
    position: relative;
  }

  .segmented-input {
    position: relative;
    display: flex;
    align-items: center;
    gap: var(--size-sm);
    height: var(--input-height, auto);
    min-height: 2rem;
    padding: 0 var(--size-md);
    font-size: var(--input-font-size, inherit);
    color: oklch(var(--color-text));
    background-color: oklch(var(--color-primary-accent));
    border: 1px solid oklch(var(--color-secondary));
    border-radius: var(--size-sm);
  }

  .segmented-input:focus-within {
    outline: 1px solid oklch(var(--color-text) / 0.5);
    outline-offset: -1px;
  }

  .floating-label {
    position: absolute;
    left: var(--size-md);
    top: 0;
    transform: translateY(-50%);
    font-size: var(--text-2xs);
    color: oklch(var(--color-text));
    pointer-events: none;
    text-shadow: var(--text-shadow);
    white-space: nowrap;
  }

  .segments {
    display: flex;
    align-items: center;
    flex-wrap: nowrap;
    gap: 0.15rem;
    font-variant-numeric: tabular-nums;
  }

  .datetime-group {
    display: inline-flex;
    align-items: center;
  }

  .segment {
    box-sizing: content-box;
    width: 2.4ch;
    padding: 0.1rem 0.12rem;
    border: none;
    border-radius: 0.2rem;
    background: transparent;
    color: oklch(var(--color-text));
    font-family:
      ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    font-size: inherit;
    font-variant-numeric: tabular-nums;
    text-align: center;
    outline: none;
  }

  .segment.year {
    width: 4.4ch;
  }

  .segment::placeholder {
    color: oklch(var(--color-text) / 0.4);
  }

  .segment:focus {
    background-color: oklch(var(--color-secondary) / 0.5);
  }

  .part-sep {
    opacity: 0.65;
    user-select: none;
  }

  .date-time-gap {
    display: inline-block;
    width: 0.45rem;
  }

  .range-sep {
    margin: 0 0.25rem;
    opacity: 0.7;
    user-select: none;
  }

  .suffix {
    display: flex;
    align-items: center;
    margin-left: auto;
    gap: 0.1rem;
  }

  .calendar-toggle {
    display: flex;
    align-items: center;
    background: none;
    border: none;
    cursor: pointer;
    color: inherit;
    padding: 0.15rem;
  }

  .clear {
    background: none;
    border: none;
    cursor: pointer;
    color: oklch(var(--color-text));
    padding: 0.15rem;
  }

  .clear:hover {
    color: red;
  }

  .calendar-container {
    display: flex;
    flex-direction: column;
    gap: var(--size-lg);
    position: absolute;
    top: 100%;
    right: 0;
    padding: var(--size-lg);
    margin-top: var(--size-md);
    background-color: oklch(var(--color-primary) / 0.85);
    backdrop-filter: blur(var(--blur-sm));
    border: 1px solid oklch(var(--color-secondary));
    border-radius: var(--size-md);
    z-index: 2;
  }

  .header {
    display: flex;
    justify-content: space-between;
  }

  .month-year {
    display: flex;
    gap: var(--size-md);
    font-weight: 600;
  }

  .month-button {
    width: 6rem;
    text-align: right;
  }

  .month-button,
  .year-button {
    cursor: pointer;
    background: none;
    border: none;
    font: inherit;
    color: inherit;
  }

  .arrows {
    margin-left: auto;
    display: flex;
    gap: var(--size-md);
  }
  .arrow-button {
    cursor: pointer;
    background: none;
    border: none;
    color: inherit;
  }
  .arrow-button:disabled {
    opacity: 0.3;
    cursor: not-allowed;
  }

  /* Calendar grid structure */
  .calendar-grid {
    display: flex;
    flex-direction: column;
  }

  .calendar-header {
    display: grid;
    grid-template-columns: repeat(8, auto);
  }

  .week-number-header {
    text-align: center;
    font-weight: bold;
    font-size: var(--text-xs);
    width: var(--text-xl);
    border-right: 1px solid oklch(var(--color-secondary-accent));
  }

  .weekday {
    text-align: center;
    font-weight: bold;
    font-size: var(--text-xs);
    width: var(--cell-size);
    border-bottom: 1px solid oklch(var(--color-secondary-accent));
  }

  .week-row {
    display: grid;
    grid-template-columns: repeat(8, auto);
  }

  .week-number {
    display: flex;
    align-items: center;
    justify-content: center;
    width: var(--text-xl);
    text-align: center;
    font-weight: bold;
    font-size: var(--text-2xs);
    border-right: 1px solid oklch(var(--color-secondary-accent));
  }

  .day {
    all: unset;
    position: relative;
    text-align: center;
    cursor: pointer;
    width: var(--cell-size);
    height: var(--cell-size);
    margin-top: var(--size-sm);
  }

  .day.in-range::after {
    content: "";
    position: absolute;
    inset: 0;
    z-index: -1;
    background: oklch(var(--color-secondary) / 0.5);
  }

  .day.start,
  .day.end {
    background: oklch(var(--color-secondary));
    border-radius: 50%;
    aspect-ratio: 1;
  }

  .day.start::after {
    content: "";
    position: absolute;
    inset: 0;
    z-index: -1;
    background: oklch(var(--color-secondary) / 0.5);
    border-top-left-radius: 50%;
    border-bottom-left-radius: 50%;
  }

  .day.end::after {
    content: "";
    position: absolute;
    inset: 0;
    z-index: -1;
    background: oklch(var(--color-secondary) / 0.5);
    border-top-right-radius: 50%;
    border-bottom-right-radius: 50%;
  }

  .day:hover:not(:disabled) {
    background: oklch(var(--color-secondary));
    border-radius: 50%;
    aspect-ratio: 1;
  }

  .day:disabled {
    opacity: 0.3;
    cursor: not-allowed;
  }

  .month-grid,
  .year-grid {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: var(--size-md);
  }

  .month-option,
  .year-option {
    border: none;
    background: none;
    color: oklch(var(--color-text));
    cursor: pointer;
  }

  .month-option:hover,
  .year-option:hover {
    background: oklch(var(--color-secondary) / 0.5);
  }

  .time-section {
    display: flex;
    flex-direction: column;
    gap: var(--size-sm);
    padding-top: var(--size-sm);
    border-top: 1px solid oklch(var(--color-secondary-accent));
  }

  .time-toggle {
    display: flex;
    align-items: center;
    gap: var(--size-sm);
    font-size: var(--text-xs);
    cursor: pointer;
    user-select: none;
  }

  .time-rows {
    display: flex;
    flex-direction: column;
    gap: var(--size-sm);
  }

  .time-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--size-md);
    font-size: var(--text-sm);
  }

  .time-row-label {
    opacity: 0.8;
  }

  .time-inputs {
    display: inline-flex;
    align-items: center;
    padding: 0.15rem 0.35rem;
    background-color: oklch(var(--color-primary-accent));
    border: 1px solid oklch(var(--color-secondary));
    border-radius: var(--size-sm);
    font-variant-numeric: tabular-nums;
  }

  .done-button {
    align-self: flex-end;
    padding: 0.25rem 0.75rem;
    border: 1px solid oklch(var(--color-secondary));
    border-radius: var(--size-sm);
    background: oklch(var(--color-secondary) / 0.5);
    color: oklch(var(--color-text));
    font: inherit;
    font-size: var(--text-xs);
    cursor: pointer;
  }

  .done-button:hover {
    background: oklch(var(--color-secondary));
  }
</style>
