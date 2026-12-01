// Authored separately from the host bundle. These functions execute in the isolated
// page and have no references to private helpers introduced by a bundler.
export const bootClockJS = String.raw`function bootClock() {
    window.__timelines = window.__timelines || {};
    window.__hyperframes = Object.assign({}, window.__hyperframes, { getVariables() {
        const result = Object.create(null);
        for (const node of [document.documentElement,document.querySelector("[data-composition-id]")]) {
            for(const v of JSON.parse(node?.getAttribute("data-composition-variables") || "[]")) result[v.id]=v.default;
        }
        return result;
    }});
    let now = 0, serial = 1, seed = 0x2b992ddf;
    const raf = new Map(), timers = new Map();
    Object.defineProperty(performance, "now", { value: () => now });
    const epoch = 1609459200000;
    const nativeDate = Date;
    window.Date = new Proxy(nativeDate, {
        construct: (target, args, newTarget) => Reflect.construct(target, args.length ? args : [epoch + now], newTarget),
        apply: () => new nativeDate(epoch + now).toString(),
    });
    Date.now = () => epoch + now;
    Math.random = () => {
        seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
        return seed / 4294967296;
    };
    window.requestAnimationFrame = (cb) => {
        const id = serial++;
        raf.set(id, cb);
        return id;
    };
    window.cancelAnimationFrame = (id) => {
        raf.delete(id);
    };
    const schedule = (fn, ms, repeat, args) => {
        if (typeof fn !== "function")
            throw Error("Используйте функцию таймера");
        const id = serial++, delay = Math.max(1, Number(ms) || 1);
        timers.set(id, {
            fn: () => fn(...args),
            due: now + delay,
            repeat: repeat ? delay : 0,
        });
        return id;
    };
    const host = window;
    host.setTimeout = (fn, ms, ...args) => schedule(fn, ms, false, args);
    host.setInterval = (fn, ms, ...args) => schedule(fn, ms, true, args);
    host.clearInterval = host.clearTimeout = (id) => { timers.delete(id ?? 0); };
    Object.defineProperty(window, "__chaClock", {
        value: (seconds, fps) => {
            const target = Math.max(0, seconds) * 1000, step = 1000 / fps;
            if (target < now - 0.001)
                throw Error("Motion: повторное открытие кадра для обратной перемотки");
            let budget = 0;
            while (now + 0.00001 < target) {
                now = Math.min(target, now + step);
                for (const [id, t] of timers) {
                    if (t.due > now)
                        continue;
                    if (++budget > 300000)
                        throw Error("Превышен лимит обработчиков времени Motion");
                    if (t.repeat)
                        t.due = now + t.repeat;
                    else
                        timers.delete(id);
                    t.fn();
                }
                const callbacks = Array.from(raf.values());
                raf.clear();
                for (const cb of callbacks) {
                    if (++budget > 300000)
                        throw Error("Превышен лимит анимаций");
                    cb(now);
                }
            }
        },
    });
}`;

export const bootSourceJS = String.raw`function bootSource() {
    // Runs inside the isolated Chromium, never the host app. Native HTML functions,
    // GSAP timelines, nested scenes and explicitly seekable JS share a frame clock.
    document
        .querySelectorAll("[data-composition-src]")
        .forEach((el) => {
        const f = document.createElement("iframe");
        f.dataset.chaChild = "true";
        f.style.cssText =
            "border:0;width:100%;height:100%;display:block;background:transparent";
        f.src = el.dataset.compositionSrc;
        el.appendChild(f);
    });
}`;

export const seekSceneJS = String.raw`async function seekScene(time, fps, rateTimes = {}) {
    const w = window;
    w.__chaClock?.(time, fps);
    w.gsap?.ticker?.sleep();
    for (const tl of Object.values(w.__timelines ?? {})) {
        tl.pause();
        if (tl.totalTime)
            tl.totalTime(time, false);
        else
            tl.seek?.(time);
    }
    await w.__chaSeek?.(time, Math.round(time * fps));
    for (const anim of document.getAnimations()) {
        anim.pause();
        anim.currentTime = time * 1000;
    }
    const pending = [];
    for (const el of document.querySelectorAll("[data-start],[data-duration],[data-cha-keys],video,audio")) {
        let local = time;
        const chain = [];
        for (let a = el; a; a = a.parentElement)
            chain.push(a);
        let visible = true;
        for (const ancestor of chain.reverse()) {
            const start = Number(ancestor.dataset.start ?? 0), duration = Number(ancestor.dataset.duration ?? (Number(ancestor.dataset.end ?? Infinity)-start));
            if (local < start || local >= start + duration)
                visible = false;
            local =
                (local - start) * Number(ancestor.dataset.playbackRate ?? 1) +
                    Number(ancestor.dataset.mediaStart ?? ancestor.dataset.playbackStart ?? 0);
        }
        if(el.dataset.chaRateIndex !== undefined && rateTimes[el.dataset.chaRateIndex] !== undefined)local=rateTimes[el.dataset.chaRateIndex];
        el.toggleAttribute("data-cha-inactive", !visible);
        if (el.dataset.chaKeys) {
            const keys = JSON.parse(el.dataset.chaKeys);
            const f = local * fps;
            const b = keys.find((k) => k.frame >= f) ?? keys.at(-1), a = keys.filter((k) => k.frame <= f).at(-1) ?? b;
            if (a && b) {
                let t = a === b
                    ? 0
                    : Math.max(0, Math.min(1, (f - a.frame) / (b.frame - a.frame)));
                t =
                    b.ease === "hold"
                        ? 0
                        : b.ease === "in"
                            ? t * t
                            : b.ease === "out"
                                ? 1 - (1 - t) ** 2
                                : b.ease === "inOut"
                                    ? t * t * (3 - 2 * t)
                                    : t;
                const bez = (x, out, y, inc) => out === undefined && inc === undefined
                    ? x + (y - x) * t
                    : (1 - t) ** 3 * x +
                        3 * (1 - t) ** 2 * t * (x + (out ?? 0)) +
                        3 * (1 - t) * t * t * (y + (inc ?? 0)) +
                        t ** 3 * y;
                el.style.translate =
                    bez(a.x, a.outX, b.x, b.inX) +
                        "px " +
                        bez(a.y, a.outY, b.y, b.inY) +
                        "px";
            }
        }
        if (visible && el instanceof HTMLVideoElement) {
            el.muted = true;
            el.pause();
            if (el.readyState < 2)
                await new Promise((ok, no) => {
                    el.addEventListener("loadeddata", () => ok(), { once: true });
                    el.addEventListener("error", () => no(Error("Медиа недоступно")), {
                        once: true,
                    });
                });
            const at = Math.max(0, Math.min(local, Number.isFinite(el.duration)
                ? Math.max(0, el.duration - 0.00001)
                : local));
            if (Math.abs(el.currentTime - at) > 0.0001) {
                pending.push(new Promise((ok) => el.addEventListener("seeked", () => ok(), { once: true })));
                el.currentTime = at;
            }
        }
    }
    await Promise.all(pending);
    await document.fonts.ready;
    await Promise.all(Array.from(document.images, (img) => img.decode().catch(() => { })));
    if(w.__player && document.querySelector("[data-color-grading]")){
      if(w.__player.renderSeek)w.__player.renderSeek(time);else w.__player.seek(time);
      await w.__hfWaitForSeekCompletion?.();
    }
}`;
