(function () {
  "use strict";
  if (typeof WorkerGlobalScope === "undefined" || typeof self === "undefined" || !(self instanceof WorkerGlobalScope)) return;
  var scope = self;
  var RESUME = 0, END = 1;
  function createJspiImports(fail) {
    var api = WebAssembly;
    var promises = new Map();
    var nextId = 1, run = null, ending = false;
    var report = function (error) { if (!ending) fail(error); };
    var module = {
      create: function () {
        var id = nextId++;
        var resolve;
        var promise = new Promise(function (r) { resolve = r; });
        promises.set(id, { promise: promise, resolve: resolve });
        return id;
      },
      await: new api.Suspending(function (id) {
        var entry = promises.get(id);
        if (entry === undefined) throw new Error("No JSPI promise " + String(id) + " to wait for");
        if (ending) { promises.delete(id); return Promise.resolve(END); }
        return entry.promise;
      }),
      resolve: function (id) {
        var entry = promises.get(id);
        promises.delete(id);
        if (entry) entry.resolve(ending ? END : RESUME);
      },
      drop: function (id) { promises.delete(id); },
      run: function (id) {
        if (run === null) throw new Error("A fiber started before the module's exports were attached");
        run(id).catch(report);
      }
    };
    return {
      module: module,
      attach: function (exports) {
        var runExport = exports["teavm.jspi.run"];
        if (typeof runExport === "function") run = api.promising(runExport);
      },
      terminate: function () {
        ending = true;
        promises.forEach(function (entry) { entry.resolve(END); });
        promises.clear();
      }
    };
  }
  function createAsyncImports() {
    var channel = new MessageChannel();
    var due = new Map();
    var nextId = 1;
    channel.port1.onmessage = function () {
      var first = due.entries().next();
      if (!first.done) {
        var id = first.value[0], fn = first.value[1];
        due.delete(id);
        fn();
      }
    };
    return {
      offer: function (instance, fn, time) {
        var delay = time - Date.now();
        if (delay > 0) return setTimeout(function () { fn(instance); }, delay);
        var id = -nextId++;
        due.set(id, function () { fn(instance); });
        channel.port2.postMessage(0);
        return id;
      },
      kill: function (id) {
        if (id < 0) due.delete(id);
        else clearTimeout(id);
      }
    };
  }
  function installClock(imports) {
    var date = imports.teavmDate;
    if (typeof date === "object" && date !== null) date.currentTimeMillis = function () { return Date.now(); };
  }
  function createInbox() {
    var queue = [], waiting = null, ended = false;
    return {
      push: function (envelope) {
        if (ended) return;
        if (envelope === null) ended = true;
        if (waiting) { var resolve = waiting; waiting = null; resolve(envelope); }
        else queue.push(envelope);
      },
      take: function () {
        var head = queue[0];
        if (head === undefined || head === null) return null;
        queue.shift();
        return head;
      },
      next: function () {
        if (queue.length > 0) return Promise.resolve(queue.shift());
        return new Promise(function (resolve) { waiting = resolve; });
      }
    };
  }
  var inbox = createInbox();
  var unwind = function () {};
  var role = "";
  var build = null;
  scope.__incariParent = {
    send: function (kind, data) { scope.postMessage({ kind: kind, data: data }, [data]); },
    take: function () { return inbox.take(); },
    next: function () { return inbox.next(); },
    close: function () { unwind(); scope.postMessage({ kind: -1, data: new ArrayBuffer(0) }); scope.close(); }
  };
  function startChild(childRole) {
    if (typeof Worker === "undefined" || !build) return null;
    var info = scope.__incariShim || {};
    var childInbox = createInbox();
    var channel = new MessageChannel();
    channel.port1.onmessage = function (ev) {
      var req = ev.data;
      if (!req || req.id === undefined) return;
      var init = req.range ? { headers: { range: req.range } } : undefined;
      scope.fetch(req.url, init).then(function (res) {
        if (!res.ok) { channel.port1.postMessage({ id: req.id, error: "HTTP " + res.status }); return; }
        var ct = res.headers.get("Content-Type") || "application/octet-stream";
        return res.blob().then(function (blob) {
          channel.port1.postMessage({ id: req.id, blob: blob, status: res.status, statusText: res.statusText || "OK", headers: { "Content-Type": ct, "Content-Length": String(blob.size), "Accept-Ranges": "bytes" } });
        });
      }, function (err) {
        channel.port1.postMessage({ id: req.id, error: String((err && err.message) || err) });
      });
    };
    var w;
    try {
      w = new Worker(scope.location.href, { type: "module", name: "incari-" + childRole });
    } catch (e) { return null; }
    w.onmessage = function (event) {
      var d = event.data;
      if (d && d.kind === -1) { childInbox.push(null); return; }
      if (d && typeof d.kind === "number") childInbox.push({ kind: d.kind, data: d.data });
    };
    w.onerror = function (event) {
      scope.console.error("[Incari] The " + childRole + " worker failed: " + ((event && event.message) || event));
      childInbox.push(null);
    };
    w.postMessage({ __incariShimPort: channel.port2, base: info.base || null, scripts: info.scripts || {} }, [channel.port2]);
    w.postMessage({ start: { runtime: build.runtime, module: build.module, jspi: build.jspi, role: childRole, query: build.query || "" }, storage: null });
    return {
      send: function (kind, data) { w.postMessage({ kind: kind, data: data }, [data]); },
      take: function () { return childInbox.take(); },
      next: function () { return childInbox.next(); },
      close: function () { w.postMessage({ kind: -1, data: new ArrayBuffer(0) }); setTimeout(function () { w.terminate(); }, 5000); childInbox.push(null); }
    };
  }
  async function loadRuntime(url) {
    var res = await scope.fetch(url);
    if (!res.ok) throw new Error("Couldn't load " + url + ": " + res.status);
    var text = await res.text();
    var blobUrl = URL.createObjectURL(new Blob([text], { type: "text/javascript" }));
    try {
      await import(blobUrl);
    } finally {
      URL.revokeObjectURL(blobUrl);
    }
  }
  async function start(message, compiled, mobile) {
    build = message;
    await loadRuntime(message.runtime);
    var runtime = scope.TeaVM;
    if (runtime === undefined) throw new Error(message.runtime + " didn't define TeaVM's loader");
    var jspi = message.jspi ? createJspiImports(function (error) { scope.console.error("[Incari] Worker:", error); }) : null;
    var options = {
      stackDeobfuscator: { enabled: false },
      installImports: function (imports) {
        installClock(imports);
        if (jspi !== null) imports.teavmJspi = jspi.module;
        imports.teavmAsync = createAsyncImports();
      }
    };
    // On phones, keep the worker's WebAssembly heap from growing without bound.
    if (mobile) options.memory = { maxSize: 384 * 1024 * 1024 };
    var teavm = await runtime.wasmGC.load(compiled || message.module, options);
    if (jspi !== null) jspi.attach(teavm.instance.exports);
    unwind = function () { if (jspi !== null) jspi.terminate(); };
    scope.__incariStartWorker = function (childRole) { return startChild(childRole); };
    teavm.exports.main(["--worker", message.role, message.query || ""]);
  }
  scope.onmessage = function (event) {
    var data = event.data;
    if (!data) return;
    if (data.start !== undefined) {
      scope.__incariStorage = data.storage || null;
      role = data.start.role;
      start(data.start, data.compiled, data.mobile).catch(function (error) {
        scope.console.error("[Incari] Worker: couldn't start the program:", error);
        scope.postMessage({ kind: -1, data: new ArrayBuffer(0) });
      });
    } else if (data.kind === -1) {
      inbox.push(null);
      if (role === "terrain") { unwind(); scope.close(); }
    } else if (typeof data.kind === "number" && data.data instanceof ArrayBuffer) {
      inbox.push({ kind: data.kind, data: data.data });
    }
  };
})();
