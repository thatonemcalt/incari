/**
 * The host page's loader: checks the browser, reads the build manifest, offers Fast (recommended) or
 * Compatible where both run (ADR 0036), streams the build with a progress bar, registers the service
 * worker that caches it, and starts the game. The game then reports its start-up steps through
 * `window.incariLoader` until its first frame, when the loading screen goes.
 *
 * Loaded by `index.html` as a module; `:app-web:pageScripts` strips the types.
 */
import { detectFeatures } from "./features.js";
import { createJspiImports, supportsJspi } from "./jspi.js";
import {
  createAsyncImports,
  createPageAsyncImports,
  createPageTimer,
  pageWakeupScope,
  startTimerWorker,
                 
} from "./wakeups.js";
import {
  buildFor,
  buildName,
  buildOptions,
  countingResponse,
  DEFAULT_MANIFEST,
  formatBytes,
  initialBuild,
  missingWasmGc,
  missingWebgl2,
  parseManifest,
  requestedBuild,
  rustPage,
  sizeOf,
  versioned,
                 
                     
                   
                  
} from "./loader.js";

/** What the game's code calls while it starts (`incari.app.web.LoaderPage`, platform-web's first frame). */
                              
                                              
                             
                                                                     
               
 

/** TeaVM's WebAssembly GC loader, which `incari.wasm-runtime.js` defines. */
                        
           
         
                  
                
                                                                                           
                                                                    
        
                                                                                            
    
 

                        
                             
                                                                           
                 
               
                 
                     
                        
                                                                  
                                                                                               
                                                                 
    
                       
     
                                                                                                
                                                   
     
                          
     
                                                                                                   
                                                                                          
     
                                              
                                                                                                 
                                                            
 

const page = window                                    ;
const options = new URLSearchParams(location.search);
/** What page-relative URLs resolve against: the single-file page's folder, whose own URL may have none. */
const pageUrl = page.incariFiles?.base ?? location.href;

const screen = element("incari-loader");
const track = element("incari-track");
const picker = element("incari-choose");
const bar = element("incari-bar");
const statusLine = element("incari-status");
const detailLine = element("incari-detail");

function element(id        )              {
  const found = document.getElementById(id);
  if (found === null) {
    throw new Error(`index.html has no #${id}`);
  }
  return found;
}

function show(status        , detail = "")       {
  statusLine.textContent = status;
  detailLine.textContent = detail;
}

/** The bar's fill, 0 to 1; null for a step that can't say how far it is (the bar pulses). */
function progress(fraction               )       {
  bar.classList.toggle("indeterminate", fraction === null);
  bar.style.width = fraction === null ? "100%" : `${String(Math.round(fraction * 1000) / 10)}%`;
}

let failed = false;

/** Stops with a message the player can act on. tools/webbuild's checks watch for the console line. */
function fail(error         )       {
  if (failed) {
    return;
  }
  failed = true;
  const text = error instanceof Error ? error.message : String(error);
  screen.classList.add("failed");
  screen.hidden = false;
  progress(1);
  show("The game couldn't start", text);
  // One line, so log readers that split on newlines still get the whole stack.
  const stack = error instanceof Error && error.stack !== undefined ? error.stack : text;
  console.error("[Incari] Crashed: " + stack.replace(/\n\s*/g, " | "));
}

/** Where the player's last pick is kept, to start the next choice on it. */
const BUILD_KEY = "incari.build";

function rememberedBuild()                {
  try {
    return localStorage.getItem(BUILD_KEY);
  } catch {
    return null;
  }
}

function rememberBuild(kind           )       {
  try {
    localStorage.setItem(BUILD_KEY, kind);
  } catch {
    // Storage blocked: the next choice starts on the recommended build.
  }
}

/**
 * Shows the choice between the builds and waits for the player's pick. A build that can't run here
 * is shown disabled, with the reason. Fast is marked as the one to use wherever it works.
 */
function askForBuild(builds                        , initial           )                     {
  show("Choose a version", "");
  track.hidden = true;
  picker.hidden = false;
  return new Promise((resolve) => {
    for (const build of builds) {
      const button = element(`incari-pick-${build.kind}`)                     ;
      // Rust's button is hidden unless this copy has it.
      button.hidden = false;
      button.disabled = !build.available;
      element(`incari-why-${build.kind}`).textContent = build.reason ?? "";
      button.addEventListener("click", () => {
        picker.hidden = true;
        track.hidden = false;
        rememberBuild(build.kind);
        resolve(build.kind);
      });
      if (build.kind === initial) {
        button.focus();
      }
    }
  });
}

async function readManifest()                         {
  let response          ;
  try {
    response = await fetch("build.json", { cache: "no-cache" });
  } catch {
    return DEFAULT_MANIFEST;
  }
  // An experiment's build (a probe) has no manifest: TeaVM's development output.
  return response.ok ? parseManifest(await response.json()) : DEFAULT_MANIFEST;
}

/**
 * Registers the service worker and waits a moment for it to take the page over, so this visit's
 * download already goes through its cache. `?sw=off` skips it (and unregisters it) for development.
 */
async function registerWorker(manifest               )                {
  const workers = navigator.serviceWorker                                      ;
  // The single-file page holds every file itself, and a page opened from the disk can't have one.
  if (workers === undefined || page.incariFiles !== undefined) {
    return;
  }
  if (options.get("sw") === "off") {
    for (const registration of await workers.getRegistrations()) {
      await registration.unregister();
    }
    return;
  }
  try {
    await workers.register("sw.js", { type: "module", scope: "./" });
    await Promise.race([workers.ready, new Promise((resolve) => setTimeout(resolve, 3000))]);
    if (workers.controller !== null && manifest.files.length > 0) {
      workers.controller.postMessage({ type: "build", keep: manifest.files.map((f) => versioned(manifest, f.path)) });
    }
  } catch (error) {
    // Older browsers have no module workers: the game runs, uncached.
    console.warn("[Incari] No service worker, so nothing is cached between visits: " + String(error));
  }
}

function loadScript(src        )                {
  return new Promise((resolve, reject) => {
    const script = document.createElement("script");
    // A script element fetches without `fetch`, so the single-file page's shim can't answer it.
    script.src = page.incariFiles?.url(src) ?? src;
    script.onload = () => {
      resolve();
    };
    script.onerror = () => {
      reject(new Error(`Couldn't load ${src}`));
    };
    document.head.append(script);
  });
}

/** Whether the service worker's cache already holds `url` (false where there's no cache to ask). */
async function cachedByWorker(url        )                   {
  try {
    return (await caches.match(url)) !== undefined;
  } catch {
    return false;
  }
}

/**
 * Downloads `url` through `fetch` with a progress bar. TeaVM's loader fetches the module itself, so
 * the page's `fetch` is wrapped for that one URL while it does: the response it gets counts its
 * bytes and still compiles as it streams.
 *
 * Not when the service worker already has the file: nothing downloads, and the wrapper would copy
 * every chunk through JavaScript on the page's thread (a quarter of a second for the development
 * build on the desktop) and hand the browser a made-up response its compiled-code cache can't
 * recognise.
 */
async function withDownloadProgress   (url        , total        , label        , work                  )             {
  const absolute = new URL(url, pageUrl).href;
  if (await cachedByWorker(absolute)) {
    progress(null);
    show("Starting the game", "From this browser's cache");
    return work();
  }
  const original = window.fetch.bind(window);
  window.fetch = async (input                   , init              )                    => {
    const target = input instanceof Request ? input.url : new URL(String(input), pageUrl).href;
    const response = await original(input, init);
    if (target !== absolute) {
      return response;
    }
    return countingResponse(response, (received) => {
      progress(total > 0 ? Math.min(received / total, 1) : null);
      show(label, total > 0 ? `${formatBytes(received)} of ${formatBytes(total)}` : formatBytes(received));
      if (total > 0 && received >= total) {
        progress(null);
        show("Compiling the game", "");
      }
    });
  };
  try {
    return await work();
  } finally {
    window.fetch = original;
  }
}

async function startBuild(manifest               , kind           , target            )                {
  show("Loading", `The ${buildName(kind)} build`);
  await loadScript(versioned(manifest, target.runtime));
  const runtime = page.TeaVM;
  if (runtime === undefined) {
    throw new Error(`${target.runtime} didn't define TeaVM's loader`);
  }
  const moduleUrl = versioned(manifest, target.module);
  const debug =
    target.deobfuscator !== undefined && target.debugInfo !== undefined
      ? {
          enabled: true,
          path: versioned(manifest, target.deobfuscator),
          externalInfoPath: versioned(manifest, target.debugInfo),
        }
      : { enabled: false };
  // The Fast build suspends through JSPI (jspi.ts); Compatible imports none of it. Given wherever the
  // browser has JSPI, so an experiment's Fast build (no manifest to say so) runs too.
  const jspi = supportsJspi() ? createJspiImports(fail) : null;
  // A hidden page's own timers are held to a wake-up a second, then a minute (Chrome, after five
  // minutes hidden and silent): too few to answer a server's keep-alives. While hidden, the game's
  // threads wake through a channel and a worker's timer instead (wakeups.ts); `?wakeups=timers`
  // keeps TeaVM's own timers throughout.
  const timerWorker = options.get("wakeups") === "timers" ? null : startTimerWorker();
  const pageTimer = timerWorker === null ? null : createPageTimer(timerWorker);
  if (pageTimer !== null) {
    page.incariTimer = pageTimer;
  }
  if (page.incariBuild !== undefined) {
    page.incariBuild.program = { runtime: versioned(manifest, target.runtime), module: moduleUrl, jspi: jspi !== null };
  }
  const mobileTouch = page.__incariTouch !== undefined && page.__incariTouch.active === true;
  const lowRam = page.__incariLowRam === true;
  const teavm = await withDownloadProgress(moduleUrl, sizeOf(manifest, target.module), "Downloading the game", () =>
    runtime.wasmGC.load(moduleUrl, {
      stackDeobfuscator: debug,
      // On phones, keep the WebAssembly heap from growing without bound.
      // Low RAM Mode caps it lower, for 4 GB computers.
      memory: lowRam ? { maxSize: 512 * 1024 * 1024 } : mobileTouch ? { maxSize: 640 * 1024 * 1024 } : undefined,
      installImports: (imports) => {
        if (jspi !== null) {
          imports.teavmJspi = jspi.module;
        }
        // Threads woken without the browser's 4 ms timer clamp (wakeups.ts), as in singleplayer's
        // worker; on the page always only when asked, until the page's frames are measured with
        // it, and otherwise only while the page is hidden.
        if (options.get("wakeups") === "channel") {
          imports.teavmAsync = createAsyncImports();
        } else if (pageTimer !== null) {
          const pageImports = createPageAsyncImports(pageWakeupScope(pageTimer));
          imports.teavmAsync = pageImports;
          // A server message's connection thread runs as the message comes (ADR 0075);
          // `?netwake=timers` leaves it to TeaVM's timer, which play delays ~35 ms.
          if (options.get("netwake") !== "timers") {
            page.incariRunWoken = (wake) => {
              pageImports.runWoken(wake);
            };
          }
        }
      },
    }),
  );
  // The single-player server worker reuses this compiled module on phones,
  // instead of compiling a second copy.
  if ((mobileTouch || lowRam) && teavm.module !== undefined) {
    page.__incariWasmModule = teavm.module;
  }
  if (jspi !== null) {
    jspi.attach(teavm.instance.exports);
    // The engine never frees a waiting fiber's stack: a page going away ends them all, or the
    // whole game stays in the tab's memory through the next load (jspi.ts). That includes a page
    // the back/forward cache keeps, whose game can't run again: it reloads if it comes back.
    window.addEventListener("pagehide", (event) => {
      console.log(
        `[Incari] Loader: page hidden${event.persisted ? " into the back/forward cache" : ""}; ending its threads`,
      );
      jspi.terminate();
    });
    window.addEventListener("pageshow", (event) => {
      if (event.persisted) {
        location.reload();
      }
    });
  }
  show("Starting", "");
  // main() returns at the game's first suspension; the rest runs from the page's event loop.
  const usernameInput = document.getElementById("incari-username");
  const playButton = document.getElementById("incari-play");
  const usernameError = document.getElementById("incari-username-error");
  const identityScreen = document.getElementById("incari-identity");

  if (!usernameInput || !playButton || !usernameError || !identityScreen) {
    throw new Error("Incari username screen is missing.");
  }

  const requestedUsername = options.get("username") ?? options.get("name");
  if (requestedUsername && /^[A-Za-z0-9_]{3,16}$/.test(requestedUsername)) {
    usernameInput.value = requestedUsername;
  }

  playButton.disabled = false;
  playButton.textContent = "Play";

  const username = await new Promise((resolve) => {
    playButton.addEventListener("click", () => {
      const value = usernameInput.value.trim();

      if (!/^[A-Za-z0-9_]{3,16}$/.test(value)) {
        usernameError.textContent =
          "Use 3–16 letters, numbers, or underscores.";
        usernameInput.focus();
        return;
      }

      playButton.disabled = true;
      usernameInput.disabled = true;
      usernameError.textContent = "";
      resolve(value);
    });
  });

  identityScreen.hidden = true;

  console.log("[Incari] Starting with username argument:", username);
  // The game's web entry reads the offline name from the page URL's `name` parameter.
  const pageParams = new URLSearchParams(location.search);
  pageParams.set("name", username);
  history.replaceState(null, "", `${location.pathname}?${pageParams.toString()}${location.hash}`);
  teavm.exports.main(["--username", username]);
}

async function boot()                {
  // The game's stacks run deep; JavaScript keeps 10 frames of a trace by default.
  Error.stackTraceLimit = 1000;
  // An error that escapes Java (a JavaScript exception in the runtime) ends the game. main()
  // returns at the first suspension, so later ones only reach the window's handlers.
  // Not one from a browser extension's script, which isn't the game's to end.
  window.addEventListener("error", (event) => {
    if (/^(chrome|moz|safari(-web)?)-extension:/.test(event.filename)) {
      console.warn(`[Incari] Ignored an extension's error: ${event.message}`);
      return;
    }
    fail(event.error ?? event.message);
  });
  window.addEventListener("unhandledrejection", (event) => {
    fail(event.reason);
  });
  page.incariLoader = {
    status: (text) => {
      if (!failed) {
        progress(null);
        show(text, "");
      }
    },
    done: () => {
      if (!failed) {
        screen.hidden = true;
      }
    },
  };

  show("Checking your browser");
  progress(null);
  const features = await detectFeatures();
  const manifest = await readManifest();
  const builds = buildOptions(features, manifest);
  // Rust needs neither (it draws through WebGPU); where it can run, the choice says what can't.
  const missing = missingWebgl2(features) ?? missingWasmGc(features);
  if (missing !== null && !builds.some((build) => build.kind === "rust" && build.available)) {
    throw new Error(missing);
  }
  // The player picks where more than one build can run; `?build=fast`, `compatible` or `rust`
  // picks in the address (the checks and the benchmark do), and a browser that can run only one runs it.
  const runnable = builds.filter((build) => build.available);
  if (runnable.length === 0) {
    throw new Error(builds.map((build) => build.reason).join(" "));
  }
  const requested = requestedBuild(options.get("build"));
  const only = runnable.length === 1 ? runnable[0]?.kind : undefined;
  const picked = requested ?? only ?? (await askForBuild(builds, initialBuild(builds, rememberedBuild())));
  const choice = buildFor(picked, builds, manifest);
  if (choice.kind === "unsupported") {
    throw new Error(choice.reason);
  }
  if (choice.kind === "rust") {
    // Its own page, files and service worker (ADR 0068).
    console.log("[Incari] Loader: opening the Rust build");
    location.assign(rustPage(choice.target, location.href));
    return;
  }
  page.incariBuild = {
    id: manifest.id,
    game: manifest.game,
    release: manifest.release,
    pack: manifest.pack === undefined ? null : versioned(manifest, manifest.pack),
    // The workers' programs, by the versioned URLs their loaders fetch them from.
    programs: Object.fromEntries(
      Object.entries(manifest.programs ?? {}).map(([name, program]) => [
        name,
        { runtime: versioned(manifest, program.runtime), module: versioned(manifest, program.module) },
      ]),
    ),
  };
  const why =
    requested !== null ? "asked for in the address" : only !== undefined ? "the only one that runs here" : "picked";
  console.log(
    `[Incari] Loader: build ${manifest.id.slice(0, 12)} (${manifest.release ? "release" : "development"}), running ${buildName(
      choice.kind,
    )} (${why}); JSPI ${features.jspi ? "yes" : "no"}, cross-origin isolated ${features.crossOriginIsolated ? "yes" : "no"}`,
  );
  await registerWorker(manifest);
  const started = performance.now();
  await startBuild(manifest, choice.kind, choice.target);
  console.log(`[Incari] Loader: build loaded and started in ${String(Math.round(performance.now() - started))} ms`);
}

boot().catch(fail);
