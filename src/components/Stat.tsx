export function Stat({
  value,
  label,
  color = "",
}: {
  value: number;
  label: string;
  color?: string;
}) {
  return (
    <div className={`stat ${color}`}>
      <strong>{value.toString().padStart(2, "0")}</strong>
      <span>{label}</span>
    </div>
  );
}
