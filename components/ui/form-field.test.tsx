import assert from "node:assert/strict";
import { describe, it } from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CompactAskComposer } from "@/components/compact/CompactAskComposer";
import { LlmSettingsSection } from "@/components/settings/LlmSettingsSection";
import { SttSettingsSection } from "@/components/settings/SttSettingsSection";
import { AlertBanner } from "@/components/shell/AlertBanner";
import { FormField, useFormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";

describe("FormField", () => {
  it("generates deterministic IDs with useId() and links Label htmlFor to control id", () => {
    const html = renderToStaticMarkup(
      <FormField label="API Key">
        {(fieldProps) => <Input {...fieldProps} type="password" />}
      </FormField>,
    );

    const forMatch = html.match(/for="([^"]+)"/);
    const idMatch = html.match(/<input[^>]*id="([^"]+)"/);
    assert.ok(forMatch?.[1], "Label should render htmlFor attribute");
    assert.ok(idMatch?.[1], "Input should render id attribute");
    assert.equal(forMatch[1], idMatch[1], "Label htmlFor must match input id");
    assert.ok(
      !html.includes('aria-invalid="'),
      "Valid field omits aria-invalid attribute",
    );
    assert.ok(
      !html.includes("aria-describedby"),
      "Field without description or error omits aria-describedby",
    );
  });

  it("links both error (role=alert) and description via aria-describedby and sets aria-invalid", () => {
    const html = renderToStaticMarkup(
      <FormField
        id="oai-base"
        label="Base URL"
        description="Enter an OpenAI-compatible root URL."
        error="Enter a valid AI Provider Base URL."
      >
        {(fieldProps) => <Input {...fieldProps} />}
      </FormField>,
    );

    assert.ok(html.includes('for="oai-base"'));
    assert.ok(html.includes('id="oai-base"'));
    assert.ok(html.includes('aria-invalid="true"'));

    const descIdMatch = html.match(
      /<p[^>]*id="([^"]+)"[^>]*>Enter an OpenAI-compatible root URL\.<\/p>/,
    );
    const errIdMatch = html.match(
      /<p[^>]*id="([^"]+)"[^>]*role="alert"[^>]*>Enter a valid AI Provider Base URL\.<\/p>/,
    );
    const describedByMatch = html.match(/aria-describedby="([^"]+)"/);

    assert.ok(descIdMatch?.[1], "Helper paragraph should have an id");
    assert.ok(
      errIdMatch?.[1],
      "Error paragraph should have an id and role=alert",
    );
    assert.ok(describedByMatch?.[1], "Input should have aria-describedby");

    const ids = describedByMatch[1].split(/\s+/);
    assert.ok(
      ids.includes(errIdMatch[1]),
      "aria-describedby must include error id",
    );
    assert.ok(
      ids.includes(descIdMatch[1]),
      "aria-describedby must include description id",
    );
  });

  it("provides control props via useFormField context and supports hideLabel", () => {
    function ContextTextarea() {
      const field = useFormField();
      assert.ok(field, "useFormField should return context inside FormField");
      return (
        <Textarea
          id={field.id}
          aria-invalid={field["aria-invalid"]}
          aria-describedby={field["aria-describedby"]}
        />
      );
    }

    const html = renderToStaticMarkup(
      <FormField
        id="notes-field"
        label="Interview notes"
        hideLabel
        error="Notes required"
      >
        <ContextTextarea />
      </FormField>,
    );

    assert.ok(html.includes('for="notes-field"'));
    assert.ok(html.includes("sr-only"));
    assert.ok(html.includes('id="notes-field"'));
    assert.ok(html.includes('aria-invalid="true"'));
    assert.ok(html.includes('role="alert"'));
    assert.ok(html.includes("Notes required"));
  });
});

describe("Settings forms use FormField", () => {
  it("renders LlmSettingsSection with FormField labels and noValidate", () => {
    const html = renderToStaticMarkup(
      <LlmSettingsSection
        status={null}
        onStatusChange={() => {}}
        onError={() => {}}
        onInfo={() => {}}
      />,
    );

    assert.ok(/novalidate/i.test(html));
    assert.ok(html.includes('for="oai-key"'));
    assert.ok(html.includes('id="oai-key"'));
  });

  it("renders SttSettingsSection with FormField labels, noValidate, and Custom Vocabulary panel", () => {
    const html = renderToStaticMarkup(
      <SttSettingsSection
        status={null}
        onStatusChange={() => {}}
        onError={() => {}}
        onInfo={() => {}}
      />,
    );

    assert.ok(/novalidate/i.test(html));
    assert.ok(html.includes('for="oai-stt-model"'));
    assert.ok(html.includes('id="oai-stt-model"'));
    assert.ok(html.includes('for="oai-stt-lang"'));
    assert.ok(html.includes('id="oai-stt-lang"'));
    assert.ok(html.includes("Custom Vocabulary"));
    assert.ok(html.includes("Auto-boost terms from active interview profile"));
    assert.ok(html.includes("0 / 50 terms"));
    assert.ok(html.includes("Manual terms (optional)"));
  });
});

describe("AlertBanner wrapping", () => {
  it("wraps multi-sentence error messages with break-words whitespace-normal without line-clamp or truncate in full mode", () => {
    const longMessage =
      "Authentication failed because your API key was rejected by the upstream provider. Open Settings to verify your credentials and try again.";
    const html = renderToStaticMarkup(
      <AlertBanner message={longMessage} onDismiss={() => {}} />,
    );

    assert.ok(html.includes('role="alert"'));
    assert.ok(html.includes("break-words"));
    assert.ok(html.includes("whitespace-normal"));
    assert.ok(!html.includes("truncate"), "AlertBanner must not use truncate");
    assert.ok(
      !html.includes("line-clamp-2"),
      "Full AlertBanner must not clip multi-sentence errors with line-clamp-2",
    );
    assert.ok(html.includes(longMessage));
  });

  it("retains compact line-clamp-2 with break-words whitespace-normal in compact mode", () => {
    const html = renderToStaticMarkup(
      <AlertBanner compact message="Compact alert message" />,
    );

    assert.ok(html.includes("break-words"));
    assert.ok(html.includes("whitespace-normal"));
    assert.ok(html.includes("line-clamp-2"));
  });
});

describe("CompactAskComposer error accessibility", () => {
  it("associates askMic.error with #compact-ask-input via aria-describedby and role=alert", () => {
    const html = renderToStaticMarkup(
      <CompactAskComposer
        askInput=""
        setAskInput={() => {}}
        askInputRef={{ current: null }}
        attachedImages={[]}
        removeImageAt={() => {}}
        clearAttachedImages={() => {}}
        maxImages={3}
        chat={
          {
            messages: [],
            isStreaming: false,
            error: null,
            send: async () => {},
            abort: () => {},
            reset: () => {},
            regenerate: async () => {},
            canRegenerate: false,
          } as unknown as Parameters<typeof CompactAskComposer>[0]["chat"]
        }
        askMic={
          {
            state: "error",
            level: 0,
            isActive: false,
            error: "Microphone permission denied",
            start: async () => {},
            stop: () => {},
            cancel: () => {},
          } as unknown as Parameters<typeof CompactAskComposer>[0]["askMic"]
        }
        ptt={
          {
            isTapLocked: false,
            pointerHandlers: {},
            keyboardHandlers: {},
            cancel: () => {},
          } as unknown as Parameters<typeof CompactAskComposer>[0]["ptt"]
        }
        isLoading={false}
        setOutputMode={() => {}}
        submitAskInput={() => {}}
      />,
    );

    assert.ok(html.includes('for="compact-ask-input"'));
    assert.ok(html.includes('id="compact-ask-input"'));
    assert.ok(html.includes('aria-invalid="true"'));
    const errMatch = html.match(
      /<p[^>]*id="([^"]+)"[^>]*role="alert"[^>]*>Microphone permission denied<\/p>/,
    );
    assert.ok(errMatch?.[1], "askMic.error should render with role=alert");
    assert.ok(
      html.includes(`aria-describedby="${errMatch[1]}"`),
      "compact ask input should reference askMic.error via aria-describedby",
    );
  });
});
