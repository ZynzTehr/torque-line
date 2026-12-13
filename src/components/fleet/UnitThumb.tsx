import { icons } from "@/components/icons";
import type { EquipmentType } from "@/domain/types";

export const UNIT_TYPE_LABEL: Record<EquipmentType, string> = {
  tractor: "Tractor",
  trailer: "Trailer",
  reefer: "Reefer",
};

/** Unit thumbnail showing the attached unit photo, or a subtle equipment icon fallback. */
export function UnitThumb({
  photoId,
  unitNumber,
  type,
  size = "sm",
}: {
  photoId: string | null | undefined;
  unitNumber: string;
  type: EquipmentType;
  size?: "xs" | "sm" | "lg";
}) {
  const dims =
    size === "lg" ? "h-16 w-16 rounded-lg"
      : size === "sm" ? "h-11 w-11 rounded-md"
        : "h-8 w-8 rounded";

  if (photoId) {
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img
        src={`/api/attachments/${photoId}`}
        alt={`Unit ${unitNumber}`}
        className={`${dims} shrink-0 border border-line object-cover`}
      />
    );
  }

  return (
    <span
      className={`${dims} text-secondary inline-flex shrink-0 items-center justify-center border border-line bg-surface-muted`}
      aria-hidden="true"
      title={UNIT_TYPE_LABEL[type]}
    >
      <span
        className={size === "lg" ? "h-7 w-7 [&>svg]:h-7 [&>svg]:w-7" : size === "sm" ? "h-5 w-5 [&>svg]:h-5 [&>svg]:w-5" : "h-4 w-4 [&>svg]:h-4 [&>svg]:w-4"}
        dangerouslySetInnerHTML={{ __html: icons.truck }}
      />
    </span>
  );
}
