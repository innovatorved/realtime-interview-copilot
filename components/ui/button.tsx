import { cva, type VariantProps } from "class-variance-authority";
import * as React from "react";

import { cn } from "@/lib/utils";

const buttonVariants = cva(
  "inline-flex min-h-6 min-w-6 items-center justify-center whitespace-nowrap rounded-md text-[13px] font-medium transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-surface-base disabled:pointer-events-none disabled:opacity-50",
  {
    variants: {
      variant: {
        default:
          "bg-accent text-accent-foreground font-medium hover:bg-accent-hover",
        secondary:
          "border border-border-subtle bg-surface-overlay text-text-primary hover:bg-surface-raised",
        destructive:
          "bg-destructive text-accent-foreground font-medium hover:opacity-90",
        outline:
          "border border-border-default bg-transparent text-text-primary hover:bg-surface-overlay",
        ghost:
          "text-text-secondary hover:bg-surface-overlay hover:text-text-primary",
      },
      size: {
        default: "h-9 px-3.5 py-2",
        sm: "h-8 rounded-md px-2.5 text-xs",
        icon: "h-8 w-8",
        "icon-sm": "h-6 w-6",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  },
);

type ButtonBaseProps = React.ComponentProps<"button"> &
  Omit<VariantProps<typeof buttonVariants>, "size">;

type AccessibleIconLabelProps =
  | { "aria-label": string; "aria-labelledby"?: string }
  | { "aria-labelledby": string; "aria-label"?: string };

type StandardButtonProps = ButtonBaseProps & {
  size?: Exclude<
    VariantProps<typeof buttonVariants>["size"],
    "icon" | "icon-sm"
  >;
};

type IconButtonProps = Omit<ButtonBaseProps, "aria-label" | "aria-labelledby"> &
  AccessibleIconLabelProps;

type IconSizedButtonProps = IconButtonProps & {
  size: "icon" | "icon-sm";
};

type ButtonProps = StandardButtonProps | IconSizedButtonProps;

function Button({ className, variant, size, ref, ...props }: ButtonProps) {
  return (
    <button
      className={cn(buttonVariants({ variant, size, className }))}
      ref={ref}
      {...props}
    />
  );
}

function IconButton({
  className,
  variant,
  type = "button",
  ref,
  ...props
}: IconButtonProps) {
  return (
    <button
      type={type}
      className={cn(buttonVariants({ variant, size: "icon", className }))}
      ref={ref}
      {...props}
    />
  );
}

export { Button, IconButton, buttonVariants };
export type { ButtonProps, IconButtonProps };
