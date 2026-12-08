window.__errs = [];
addEventListener("error", (e) => __errs.push(String(e.message)));
addEventListener("unhandledrejection", (e) => __errs.push(String(e.reason)));
