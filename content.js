"use strict";
(() => {
  // src/extension/scaling.ts
  var VIEW_PATH_PATTERN = /^\/view\/[^/]+\/[^/]+\/?$/;
  function isMangaeraViewUrl(href) {
    try {
      const parsed = new URL(href);
      return parsed.protocol === "https:" && parsed.hostname === "hentaiera.com" && VIEW_PATH_PATTERN.test(parsed.pathname);
    } catch {
      return false;
    }
  }
  function computeMaxFitDimensions(naturalWidth, naturalHeight, viewportWidth, viewportHeight) {
    if (!Number.isFinite(naturalWidth) || !Number.isFinite(naturalHeight) || !Number.isFinite(viewportWidth) || !Number.isFinite(viewportHeight) || naturalWidth <= 0 || naturalHeight <= 0 || viewportWidth <= 0 || viewportHeight <= 0) {
      return null;
    }
    const scaleX = viewportWidth / naturalWidth;
    const scaleY = viewportHeight / naturalHeight;
    const limitingAxis = scaleX <= scaleY ? "width" : "height";
    const scale = limitingAxis === "width" ? scaleX : scaleY;
    const width = limitingAxis === "width" ? Math.floor(viewportWidth) : Math.min(Math.floor(viewportWidth), Math.round(naturalWidth * scale));
    const height = limitingAxis === "height" ? Math.floor(viewportHeight) : Math.min(Math.floor(viewportHeight), Math.round(naturalHeight * scale));
    return {
      width,
      height,
      scale,
      limitingAxis
    };
  }

  // src/extension/readingModeCore.ts
  var ROOT_ACTIVE_CLASS = "mangaera-reading-mode";
  var STAGE_CLASS = "mangaera-rm-stage";
  var IMAGE_CLASS = "mangaera-rm-image";
  var ANCESTOR_CLASS = "mangaera-rm-ancestor";
  var HIDDEN_CLASS = "mangaera-rm-hidden";
  var TRANSLATION_CLASS = "mangaera-rm-translation";
  function findComicElements(root) {
    const preImg = root.querySelector(".pre_img");
    if (preImg instanceof HTMLElement) {
      const insideImg = preImg.querySelector("#gimg") ?? preImg.querySelector("img");
      if (insideImg instanceof HTMLImageElement) {
        return { container: preImg, image: insideImg };
      }
    }
    const standaloneImg = root.querySelector("#gimg");
    if (standaloneImg instanceof HTMLImageElement && standaloneImg.parentElement instanceof HTMLElement) {
      return {
        container: standaloneImg.parentElement,
        image: standaloneImg
      };
    }
    return null;
  }
  function createReadingModeController(options = {}) {
    const doc = options.doc ?? document;
    const win = options.win ?? window;
    const getHref = () => options.href ?? win.location.href;
    const searchRoot = options.scopeRoot ?? doc;
    const rootTarget = options.scopeRoot ?? doc.documentElement;
    let status = "idle";
    let exitedByEsc = false;
    let activeContainer = null;
    let activeImage = null;
    let savedContainerStyle = null;
    let savedImageStyle = null;
    let isApplyingStyles = false;
    let pendingSrcLoad = false;
    let lastFit = null;
    let overlayCanvas = null;
    let lastTranslatedSrc = null;
    let inFlightSrc = null;
    let translationRequestId = 0;
    const modifiedAncestors = /* @__PURE__ */ new Set();
    const hiddenElements = /* @__PURE__ */ new Set();
    let domWaitObserver = null;
    let elementObserver = null;
    let resizeObserver = null;
    const getViewport = () => {
      if (options.getViewportSize) {
        return options.getViewportSize();
      }
      return {
        width: win.innerWidth || doc.documentElement.clientWidth || 0,
        height: win.innerHeight || doc.documentElement.clientHeight || 0
      };
    };
    const buildSnapshot = () => {
      const vp = getViewport();
      return {
        status,
        src: activeImage?.getAttribute("src") ?? null,
        imageClass: activeImage?.className ?? null,
        naturalWidth: activeImage?.naturalWidth ?? 0,
        naturalHeight: activeImage?.naturalHeight ?? 0,
        viewportWidth: vp.width,
        viewportHeight: vp.height,
        fit: lastFit
      };
    };
    const emitState = () => {
      options.onStateChange?.(buildSnapshot());
    };
    const withStyleGuard = (fn) => {
      isApplyingStyles = true;
      try {
        fn();
      } finally {
        elementObserver?.takeRecords();
        isApplyingStyles = false;
      }
    };
    const clearClassMarks = () => {
      rootTarget.classList.remove(ROOT_ACTIVE_CLASS);
      activeContainer?.classList.remove(STAGE_CLASS);
      activeImage?.classList.remove(IMAGE_CLASS);
      for (const el of modifiedAncestors) {
        el.classList.remove(ANCESTOR_CLASS);
      }
      modifiedAncestors.clear();
      for (const el of hiddenElements) {
        el.classList.remove(HIDDEN_CLASS);
      }
      hiddenElements.clear();
    };
    const markAncestorsAndSiblings = (container) => {
      clearClassMarks();
      rootTarget.classList.add(ROOT_ACTIVE_CLASS);
      container.classList.add(STAGE_CLASS);
      activeImage?.classList.add(IMAGE_CLASS);
      const stopAt = options.scopeRoot ?? doc.body;
      let current = container;
      while (current && current !== stopAt && current.parentElement) {
        const parent = current.parentElement;
        if (parent !== stopAt && parent !== doc.documentElement) {
          parent.classList.add(ANCESTOR_CLASS);
          modifiedAncestors.add(parent);
        }
        for (const sibling of Array.from(parent.children)) {
          if (sibling !== current && sibling.tagName !== "SCRIPT" && sibling.tagName !== "STYLE" && sibling.tagName !== "LINK") {
            sibling.classList.add(HIDDEN_CLASS);
            hiddenElements.add(sibling);
          }
        }
        current = parent;
      }
    };
    const restoreInlineStyles = () => {
      withStyleGuard(() => {
        if (activeContainer) {
          if (savedContainerStyle === null) {
            activeContainer.removeAttribute("style");
          } else {
            activeContainer.setAttribute("style", savedContainerStyle);
          }
        }
        if (activeImage) {
          if (savedImageStyle === null) {
            activeImage.removeAttribute("style");
          } else {
            activeImage.setAttribute("style", savedImageStyle);
          }
        }
      });
    };
    const syncOverlayStyle = () => {
      if (!overlayCanvas) return;
      if (!lastFit || overlayCanvas.width <= 0 || overlayCanvas.height <= 0) {
        overlayCanvas.style.setProperty("display", "none", "important");
        return;
      }
      overlayCanvas.style.setProperty("width", `${lastFit.width}px`, "important");
      overlayCanvas.style.setProperty("height", `${lastFit.height}px`, "important");
      overlayCanvas.style.setProperty("display", "block", "important");
    };
    const ensureOverlayCanvas = () => {
      if (!activeContainer || !activeImage) return null;
      const host = activeImage.parentElement ?? activeContainer;
      if (!overlayCanvas) {
        overlayCanvas = doc.createElement("canvas");
        overlayCanvas.className = TRANSLATION_CLASS;
      }
      if (overlayCanvas.parentElement !== host) {
        withStyleGuard(() => {
          host.appendChild(overlayCanvas);
        });
      }
      return overlayCanvas;
    };
    const clearOverlayCanvas = () => {
      lastTranslatedSrc = null;
      inFlightSrc = null;
      if (!overlayCanvas) return;
      const ctx = overlayCanvas.getContext("2d");
      if (ctx && overlayCanvas.width > 0 && overlayCanvas.height > 0) {
        ctx.clearRect(0, 0, overlayCanvas.width, overlayCanvas.height);
      }
      overlayCanvas.width = 0;
      overlayCanvas.height = 0;
      withStyleGuard(() => {
        overlayCanvas.style.setProperty("display", "none", "important");
      });
    };
    const removeOverlayCanvas = () => {
      if (!overlayCanvas) return;
      withStyleGuard(() => {
        overlayCanvas?.remove();
      });
      overlayCanvas = null;
    };
    const persistComicState = async (tl, comicId, state, outcome) => {
      if (!comicId) return;
      const nextState = tl.nextComicState(state, outcome);
      try {
        await chrome.runtime.sendMessage({
          type: "SET_COMIC_TL_STATE",
          comicId,
          state: nextState
        });
      } catch {
      }
    };
    const decodeImageDataUrl = (dataUrl) => new Promise((resolve, reject) => {
      const ImgCtor = win.Image ?? Image;
      const loader = new ImgCtor();
      loader.onload = () => resolve(loader);
      loader.onerror = () => reject(new Error("decode"));
      loader.src = dataUrl;
    });
    const runTranslationForCurrentImage = async () => {
      const tl = win.__mangaeraTranslation ?? globalThis.__mangaeraTranslation;
      if (!tl || typeof chrome === "undefined" || !chrome.runtime?.sendMessage) {
        return;
      }
      if (exitedByEsc || status !== "active" || !activeImage) {
        return;
      }
      const img = activeImage;
      const imageUrl = tl.resolveImageUrl(img.currentSrc || img.getAttribute("src"), win.location.href);
      if (!imageUrl) {
        clearOverlayCanvas();
        return;
      }
      if (imageUrl === lastTranslatedSrc || imageUrl === inFlightSrc) {
        return;
      }
      clearOverlayCanvas();
      const reqId = ++translationRequestId;
      inFlightSrc = imageUrl;
      const comicId = tl.extractComicId(win.location.pathname);
      let state = { consecutiveEmpty: 0, disabled: false, hasTranslated: false };
      if (comicId) {
        try {
          const storedState = await chrome.runtime.sendMessage({
            type: "GET_COMIC_TL_STATE",
            comicId
          });
          if (storedState && typeof storedState === "object") {
            state = storedState;
          }
        } catch {
        }
        if (exitedByEsc || status !== "active" || reqId !== translationRequestId || activeImage !== img) {
          return;
        }
        if (state.disabled) {
          lastTranslatedSrc = imageUrl;
          if (inFlightSrc === imageUrl) inFlightSrc = null;
          return;
        }
      }
      let res;
      try {
        res = await chrome.runtime.sendMessage({
          type: "TRANSLATE_IMAGE",
          imageUrl,
          targetLang: "en"
        });
      } catch {
        if (reqId === translationRequestId && inFlightSrc === imageUrl) inFlightSrc = null;
        return;
      }
      if (exitedByEsc || status !== "active" || reqId !== translationRequestId || activeImage !== img) {
        return;
      }
      if (!res?.ok) {
        if (res?.reason === "empty") {
          lastTranslatedSrc = imageUrl;
          if (inFlightSrc === imageUrl) inFlightSrc = null;
          await persistComicState(tl, comicId, state, "empty");
        } else if (inFlightSrc === imageUrl) {
          inFlightSrc = null;
        }
        return;
      }
      const items = tl.clusterParagraphs(res.paragraphs, res.gleams, img.naturalWidth, img.naturalHeight);
      if (items.length === 0) {
        lastTranslatedSrc = imageUrl;
        if (inFlightSrc === imageUrl) inFlightSrc = null;
        await persistComicState(tl, comicId, state, "empty");
        return;
      }
      let sourceBitmap;
      try {
        sourceBitmap = await decodeImageDataUrl(res.imageDataUrl);
      } catch {
        if (reqId === translationRequestId && inFlightSrc === imageUrl) inFlightSrc = null;
        return;
      }
      if (reqId !== translationRequestId || exitedByEsc || status !== "active" || activeImage !== img) {
        return;
      }
      const canvas = ensureOverlayCanvas();
      if (!canvas) {
        if (inFlightSrc === imageUrl) inFlightSrc = null;
        return;
      }
      const drawWidth = sourceBitmap.naturalWidth || sourceBitmap.width || img.naturalWidth;
      const drawHeight = sourceBitmap.naturalHeight || sourceBitmap.height || img.naturalHeight;
      const drawn = tl.renderTranslationOverlay(canvas, sourceBitmap, drawWidth, drawHeight, items);
      if (drawn === 0) {
        clearOverlayCanvas();
      } else {
        withStyleGuard(() => {
          syncOverlayStyle();
        });
      }
      lastTranslatedSrc = imageUrl;
      if (inFlightSrc === imageUrl) inFlightSrc = null;
      await persistComicState(tl, comicId, state, drawn > 0 ? "translated" : "empty");
    };
    const recalculate = () => {
      if (exitedByEsc || status !== "active" || !activeContainer || !activeImage) {
        return null;
      }
      const vp = getViewport();
      const img = activeImage;
      const container = activeContainer;
      let computed = null;
      withStyleGuard(() => {
        if (!img.classList.contains(IMAGE_CLASS)) {
          img.classList.add(IMAGE_CLASS);
        }
        container.style.setProperty("max-width", "none", "important");
        container.style.setProperty("max-height", "none", "important");
        img.style.setProperty("object-fit", "contain", "important");
        if (pendingSrcLoad || !img.complete || img.naturalWidth <= 0 || img.naturalHeight <= 0) {
          img.style.removeProperty("visibility");
          img.style.setProperty("max-width", "100vw", "important");
          img.style.setProperty("max-height", "100vh", "important");
          img.style.setProperty("width", "100vw", "important");
          img.style.setProperty("height", "100vh", "important");
          img.style.setProperty("margin", "0px auto", "important");
          img.style.setProperty("display", "block", "important");
          lastFit = null;
          syncOverlayStyle();
          return;
        }
        computed = computeMaxFitDimensions(
          img.naturalWidth,
          img.naturalHeight,
          vp.width,
          vp.height
        );
        lastFit = computed;
        if (!computed) {
          img.style.removeProperty("visibility");
          syncOverlayStyle();
          return;
        }
        img.style.setProperty("max-width", "none", "important");
        img.style.setProperty("max-height", "none", "important");
        img.style.setProperty("width", `${computed.width}px`, "important");
        img.style.setProperty("height", `${computed.height}px`, "important");
        img.style.setProperty("margin", "0px auto", "important");
        img.style.setProperty("display", "block", "important");
        img.style.removeProperty("visibility");
        syncOverlayStyle();
      });
      emitState();
      return computed;
    };
    const onImageLoad = () => {
      if (exitedByEsc) return;
      pendingSrcLoad = false;
      recalculate();
      if (!pendingSrcLoad && activeImage && activeImage.complete && activeImage.naturalWidth > 0) {
        runTranslationForCurrentImage();
      }
    };
    const onImageError = () => {
      if (exitedByEsc) return;
      pendingSrcLoad = false;
      recalculate();
    };
    const onWindowResize = () => {
      if (exitedByEsc) return;
      recalculate();
    };
    const disconnectObservers = () => {
      domWaitObserver?.disconnect();
      domWaitObserver = null;
      elementObserver?.disconnect();
      elementObserver = null;
      resizeObserver?.disconnect();
      resizeObserver = null;
      activeImage?.removeEventListener("load", onImageLoad);
      activeImage?.removeEventListener("error", onImageError);
      win.removeEventListener("resize", onWindowResize);
      win.removeEventListener("keydown", onKeyDown, true);
    };
    const onKeyDown = (event) => {
      if (event.key === "Escape" && !exitedByEsc && status !== "idle" && status !== "inactive-url") {
        stopByEscape();
      }
    };
    const attachElements = (container, image) => {
      if (exitedByEsc) return;
      const isNewContainer = activeContainer !== container;
      const isNewImage = activeImage !== image;
      if (activeImage && isNewImage) {
        activeImage.removeEventListener("load", onImageLoad);
        activeImage.removeEventListener("error", onImageError);
      }
      if (isNewContainer) {
        savedContainerStyle = container.getAttribute("style");
      }
      if (isNewImage) {
        savedImageStyle = image.getAttribute("style");
        translationRequestId += 1;
        clearOverlayCanvas();
      }
      activeContainer = container;
      activeImage = image;
      status = "active";
      pendingSrcLoad = !image.complete || image.naturalWidth <= 0;
      markAncestorsAndSiblings(container);
      if (isNewImage) {
        image.addEventListener("load", onImageLoad);
        image.addEventListener("error", onImageError);
      }
      elementObserver?.disconnect();
      const ObserverCtor = win.MutationObserver ?? MutationObserver;
      const nextElementObserver = new ObserverCtor((mutations) => {
        if (isApplyingStyles || exitedByEsc) return;
        let shouldReattach = false;
        let shouldRecalc = false;
        let srcChanged = false;
        for (const mutation of mutations) {
          if (mutation.type === "childList") {
            const next = findComicElements(searchRoot);
            if (next && (next.container !== activeContainer || next.image !== activeImage)) {
              shouldReattach = true;
              break;
            }
            continue;
          }
          if (mutation.type === "attributes") {
            if (mutation.target === activeContainer && mutation.attributeName === "style") {
              savedContainerStyle = activeContainer?.getAttribute("style") ?? null;
              shouldRecalc = true;
            } else if (mutation.target === activeImage) {
              if (mutation.attributeName === "style") {
                savedImageStyle = activeImage?.getAttribute("style") ?? null;
              }
              if (mutation.attributeName === "src") {
                pendingSrcLoad = !activeImage?.complete || (activeImage?.naturalWidth ?? 0) <= 0;
                srcChanged = true;
                translationRequestId += 1;
                clearOverlayCanvas();
              }
              shouldRecalc = true;
            } else if (mutation.target === activeContainer) {
              shouldRecalc = true;
            }
          }
        }
        if (shouldReattach) {
          const next = findComicElements(searchRoot);
          if (next) {
            attachElements(next.container, next.image);
          }
          return;
        }
        if (shouldRecalc) {
          recalculate();
          if (srcChanged && !pendingSrcLoad && activeImage && activeImage.complete && activeImage.naturalWidth > 0) {
            runTranslationForCurrentImage();
          }
        }
      });
      nextElementObserver.observe(container, {
        attributes: true,
        attributeFilter: ["style", "class"],
        childList: true,
        subtree: true
      });
      nextElementObserver.observe(image, {
        attributes: true,
        attributeFilter: ["src", "data-src", "class", "style", "data-ll-status"]
      });
      elementObserver = nextElementObserver;
      if (typeof ResizeObserver !== "undefined") {
        resizeObserver?.disconnect();
        resizeObserver = new ResizeObserver(() => {
          if (!exitedByEsc && status === "active") {
            recalculate();
          }
        });
        if (options.scopeRoot) {
          resizeObserver.observe(options.scopeRoot);
        } else if (doc.documentElement) {
          resizeObserver.observe(doc.documentElement);
        }
      }
      recalculate();
      if (!pendingSrcLoad && image.complete && image.naturalWidth > 0) {
        runTranslationForCurrentImage();
      }
    };
    function stopByEscape() {
      if (exitedByEsc) return;
      exitedByEsc = true;
      status = "exited-by-esc";
      lastFit = null;
      translationRequestId += 1;
      lastTranslatedSrc = null;
      inFlightSrc = null;
      disconnectObservers();
      removeOverlayCanvas();
      clearClassMarks();
      restoreInlineStyles();
      activeContainer = null;
      activeImage = null;
      emitState();
    }
    const start = () => {
      if (exitedByEsc) {
        return false;
      }
      if (!isMangaeraViewUrl(getHref())) {
        status = "inactive-url";
        emitState();
        return false;
      }
      win.addEventListener("keydown", onKeyDown, true);
      win.addEventListener("resize", onWindowResize);
      const found = findComicElements(searchRoot);
      if (found) {
        attachElements(found.container, found.image);
        return true;
      }
      status = "waiting-for-dom";
      emitState();
      const waitRoot = options.scopeRoot ?? doc.body ?? doc.documentElement;
      if (waitRoot) {
        const ObserverCtor = win.MutationObserver ?? MutationObserver;
        const nextWaitObserver = new ObserverCtor(() => {
          if (exitedByEsc) return;
          const matched = findComicElements(searchRoot);
          if (matched) {
            domWaitObserver?.disconnect();
            domWaitObserver = null;
            attachElements(matched.container, matched.image);
          }
        });
        nextWaitObserver.observe(waitRoot, { childList: true, subtree: true });
        domWaitObserver = nextWaitObserver;
      }
      return true;
    };
    const destroy = () => {
      translationRequestId += 1;
      lastTranslatedSrc = null;
      inFlightSrc = null;
      disconnectObservers();
      removeOverlayCanvas();
      clearClassMarks();
      restoreInlineStyles();
      activeContainer = null;
      activeImage = null;
      lastFit = null;
      if (!exitedByEsc) {
        status = "idle";
      }
    };
    return {
      start,
      stopByEscape,
      recalculate,
      destroy,
      getSnapshot: buildSnapshot
    };
  }

  // src/extension/contentEntry.ts
  (() => {
    const globalWindow = window;
    if (globalWindow.__mangaeraReadingModeInitialized) {
      return;
    }
    globalWindow.__mangaeraReadingModeInitialized = true;
    const controller = createReadingModeController({
      doc: document,
      win: window
    });
    if (document.readyState === "loading") {
      document.addEventListener(
        "DOMContentLoaded",
        () => {
          controller.start();
        },
        { once: true }
      );
    } else {
      controller.start();
    }
  })();
})();
