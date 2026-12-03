const pad = (value: number) => String(value).padStart(2, '0');

export function dateTimeLocal(value: string): string {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return '';
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function shipmentTimeForSave(value: string, original?: string): string | undefined {
  // Omit an unchanged date so Oracle keeps all of the stored precision.
  if (original !== undefined && value === dateTimeLocal(original)) return undefined;
  const date = new Date(value);
  if (!Number.isFinite(date.getTime()) || dateTimeLocal(date.toISOString()) !== value.slice(0, 16)) {
    throw new Error('Enter a valid shipment time in your local time zone.');
  }
  return date.toISOString();
}
