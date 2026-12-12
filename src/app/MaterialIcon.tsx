export function MaterialIcon({ name, className = '' }: { name: string; className?: string }) {
  return <span className={`material-symbol ${className}`} aria-hidden="true">{name}</span>
}
