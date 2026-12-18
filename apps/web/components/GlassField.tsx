/**
 * A field of frosted glass tiles over a soft mint, sea and sky glow. It sits behind the Watcher on the
 * home page and is purely decorative. The tiles are plain translucent squares: the glow under them is
 * already soft, so they read as frosted without a costly backdrop blur on every tile.
 */
const COLS = 15;
const ROWS = 5;

export function GlassField() {
  return (
    <div className="glassfield" aria-hidden="true">
      <div className="glassfield-glow" />
      <div className="glassfield-tiles">
        {Array.from({ length: COLS * ROWS }, (_, i) => (
          <span key={i} className="glass-tile" />
        ))}
      </div>
    </div>
  );
}
