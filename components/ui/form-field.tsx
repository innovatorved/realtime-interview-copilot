"use client";

import * as React from "react";
import { createContext, useContext, useId } from "react";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";

export interface FormFieldControlProps {
  id: string;
  "aria-invalid": true | undefined;
  "aria-describedby": string | undefined;
}

export interface FormFieldContextValue extends FormFieldControlProps {
  descriptionId: string;
  errorId: string;
  hasDescription: boolean;
  hasError: boolean;
}

const FormFieldContext = createContext<FormFieldContextValue | null>(null);

export function useFormField(): FormFieldContextValue | null {
  return useContext(FormFieldContext);
}

export interface FormFieldProps {
  /** Optional explicit id for the form control. Falls back to React `useId()`. */
  id?: string;
  /** Label text or node rendered inside `<Label htmlFor>`. */
  label?: React.ReactNode;
  /** Visually hides the label with `sr-only` while preserving programmatic association. */
  hideLabel?: boolean;
  /** Additional classes applied to the `<Label>` element. */
  labelClassName?: string;
  /** Optional helper text linked to the control via `aria-describedby`. */
  description?: React.ReactNode;
  /** Additional classes applied to the helper text paragraph. */
  descriptionClassName?: string;
  /** Optional inline validation error rendered with `role="alert"` and linked via `aria-describedby`. */
  error?: string | null;
  /** Additional classes applied to the inline error paragraph. */
  errorClassName?: string;
  /** Additional classes applied to the outer field container. */
  className?: string;
  /** Control node or render function receiving `{ id, "aria-invalid", "aria-describedby" }`. */
  children:
    | React.ReactNode
    | ((controlProps: FormFieldControlProps) => React.ReactNode);
}

export function FormField({
  id,
  label,
  hideLabel = false,
  labelClassName,
  description,
  descriptionClassName,
  error,
  errorClassName,
  className,
  children,
}: FormFieldProps) {
  const generatedId = useId();
  const controlId = id ?? generatedId;
  const descriptionId = `${generatedId}-description`;
  const errorId = `${generatedId}-error`;

  const hasDescription = Boolean(description);
  const hasError = Boolean(error);

  const describedBy =
    [hasError ? errorId : null, hasDescription ? descriptionId : null]
      .filter(Boolean)
      .join(" ") || undefined;

  const controlProps: FormFieldControlProps = {
    id: controlId,
    "aria-invalid": hasError ? true : undefined,
    "aria-describedby": describedBy,
  };

  const contextValue: FormFieldContextValue = {
    ...controlProps,
    descriptionId,
    errorId,
    hasDescription,
    hasError,
  };

  return (
    <FormFieldContext.Provider value={contextValue}>
      <div className={cn("space-y-1.5", className)}>
        {label !== undefined && label !== null && (
          <Label
            htmlFor={controlId}
            className={cn(hideLabel && "sr-only", labelClassName)}
          >
            {label}
          </Label>
        )}
        {typeof children === "function" ? children(controlProps) : children}
        {hasDescription && (
          <p
            id={descriptionId}
            className={cn(
              "text-[11px] text-text-tertiary",
              descriptionClassName,
            )}
          >
            {description}
          </p>
        )}
        {hasError && (
          <p
            id={errorId}
            role="alert"
            className={cn("text-[11px] text-destructive", errorClassName)}
          >
            {error}
          </p>
        )}
      </div>
    </FormFieldContext.Provider>
  );
}
