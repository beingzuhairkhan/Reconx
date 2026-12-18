"use client";

import * as Dialog from "@radix-ui/react-dialog";
import { cva, type VariantProps } from "class-variance-authority";
import { X } from "lucide-react";
import type { ComponentProps, ReactNode } from "react";

export const button = cva("button", { variants: { variant: { primary: "primary", outline: "outline", ghost: "ghost", danger: "danger" } },
  defaultVariants: { variant: "outline" } });

export function Button({ variant, className, ...props }: ComponentProps<"button"> & VariantProps<typeof button>) {
  return <button className={button({ variant, className })} {...props} />;
}

export function Modal({ title, description, trigger, children }: { title: string; description: string; trigger: ReactNode; children: ReactNode }) {
  return <Dialog.Root><Dialog.Trigger asChild>{trigger}</Dialog.Trigger>
    <Dialog.Portal><Dialog.Overlay className="overlay" /><Dialog.Content className="dialog">
      <Dialog.Title>{title}</Dialog.Title><Dialog.Description>{description}</Dialog.Description>
      <Dialog.Close className="icon-button dialog-close" aria-label="Close dialog"><X size={18} /></Dialog.Close>
      {children}
    </Dialog.Content></Dialog.Portal>
  </Dialog.Root>;
}

export const ModalClose = Dialog.Close;

