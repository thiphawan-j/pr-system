"use client";

import { Eye, LoaderCircle } from "lucide-react";
import { useLinkStatus } from "next/link";

export function PurchaseRequestOpenIcon({ loadingLabel }: { loadingLabel: string }) {
  const { pending } = useLinkStatus();

  return (
    <>
      {pending ? (
        <LoaderCircle
          aria-hidden="true"
          className="animate-spin motion-reduce:animate-none"
          data-testid="pr-open-spinner"
        />
      ) : <Eye aria-hidden="true" />}
      <span className="sr-only" role="status">{pending ? loadingLabel : ""}</span>
    </>
  );
}
