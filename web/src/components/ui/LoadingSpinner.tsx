export function LoadingSpinner({
  size = 20,
  className = '',
  decorative = false
}: {
  size?: number;
  className?: string;
  decorative?: boolean;
}) {
  return (
    <div
      className={`loading-spinner${className ? ` ${className}` : ''}`}
      style={{ width: size, height: size, borderWidth: size / 7 }}
      aria-hidden={decorative || undefined}
      role={decorative ? undefined : 'status'}
      aria-live={decorative ? undefined : 'polite'}
    />
  );
}
