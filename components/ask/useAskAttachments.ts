"use client";

import { useCallback, useState, type RefObject } from "react";
import { useAskScreenshotBridge } from "@/components/ask/useAskScreenshotBridge";
import { trackAnalyticsEvent } from "@/lib/analytics";
import { MAX_IMAGES } from "@/lib/constant";
import { isVisionScreenshotDataUrl } from "@/lib/vision-screenshot";

interface UseAskAttachmentsOptions {
  bridgeEnabled: boolean;
  inputRef: RefObject<HTMLInputElement | null>;
  surface: "full" | "compact";
  onAttach?: () => void;
  onError: (message: string | null) => void;
}

export function useAskAttachments({
  bridgeEnabled,
  inputRef,
  surface,
  onAttach,
  onError,
}: UseAskAttachmentsOptions) {
  const [attachedImages, setAttachedImages] = useState<string[]>([]);
  const [isCapturing, setIsCapturing] = useState(false);

  const appendImage = useCallback((dataUrl: string) => {
    setAttachedImages((prev) => {
      if (prev.length >= MAX_IMAGES) return prev;
      if (prev.includes(dataUrl)) return prev;
      return [...prev, dataUrl];
    });
  }, []);

  const removeImageAt = useCallback((index: number) => {
    setAttachedImages((prev) => prev.filter((_, i) => i !== index));
  }, []);

  const clearAttachedImages = useCallback(() => setAttachedImages([]), []);

  useAskScreenshotBridge({
    enabled: bridgeEnabled,
    appendImage,
    inputRef,
    onAttach,
  });

  const captureScreen = useCallback(async () => {
    if (!window.electronAPI?.screen) return;
    if (attachedImages.length >= MAX_IMAGES) {
      onError(`You can attach at most ${MAX_IMAGES} screenshots per question.`);
      return;
    }
    setIsCapturing(true);
    onError(null);
    try {
      const result = await window.electronAPI.screen.capture();
      if (result.success) {
        const dataUrl = result.dataUrl.trim();
        if (!isVisionScreenshotDataUrl(dataUrl)) {
          onError(
            "Screenshot could not be attached (invalid image data). Try again.",
          );
          return;
        }
        appendImage(dataUrl);
        onAttach?.();
        trackAnalyticsEvent("screen_attached_to_question", {
          ...(surface === "compact" ? { surface } : {}),
          attached_count: Math.min(attachedImages.length + 1, MAX_IMAGES),
        });
        if (surface === "compact") {
          setTimeout(() => inputRef.current?.focus(), 50);
        }
      } else {
        onError(`Could not capture screen: ${result.error}`);
      }
    } catch (err) {
      onError(
        `Could not capture screen: ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      setIsCapturing(false);
    }
  }, [
    appendImage,
    attachedImages.length,
    inputRef,
    onAttach,
    onError,
    surface,
  ]);

  return {
    attachedImages,
    isCapturing,
    appendImage,
    removeImageAt,
    clearAttachedImages,
    captureScreen,
  };
}
