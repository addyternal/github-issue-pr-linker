(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.DateRanges = api;
})(typeof globalThis !== "undefined" ? globalThis : this, () => {
  const pad = value => String(value).padStart(2, "0");
  const toYmd = date => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  const atNoon = date => new Date(date.getFullYear(), date.getMonth(), date.getDate(), 12);
  const addDays = (date, days) => new Date(date.getFullYear(), date.getMonth(), date.getDate() + days, 12);
  const startOfWeek = date => addDays(date, -((date.getDay() + 6) % 7));

  function resolve(preset, customStart = "", now = new Date()) {
    const today = atNoon(now);
    let from;

    switch (preset) {
      case "today":
        from = today;
        break;
      case "yesterday":
        from = addDays(today, -1);
        break;
      case "this_week":
        from = startOfWeek(today);
        break;
      case "last_week": {
        const thisMonday = startOfWeek(today);
        from = addDays(thisMonday, -7);
        break;
      }
      case "this_month":
        from = new Date(today.getFullYear(), today.getMonth(), 1, 12);
        break;
      case "last_month":
        from = new Date(today.getFullYear(), today.getMonth() - 1, 1, 12);
        break;
      case "custom":
        return customStart || null;
      default:
        return null;
    }

    return toYmd(from);
  }

  return { resolve };
});
