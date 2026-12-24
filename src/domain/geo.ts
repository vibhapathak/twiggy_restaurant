interface Point { lat: number; lng: number }

export function distanceKm(a: Point, b: Point) {
  const rad = Math.PI / 180;
  const h = Math.sin(((b.lat - a.lat) * rad) / 2) ** 2
    + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(((b.lng - a.lng) * rad) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
}

/** 30 km/h in a straight line, which is 2 minutes per km. */
export const travelMinutes = (from: Point, to: Point) => Math.ceil(distanceKm(from, to) * 2);
