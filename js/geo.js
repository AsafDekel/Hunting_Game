/** Distance in meters between {lat, lon} points (haversine). */
export function distanceMeters(a, b) {
  const R = 6371000, rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad, dLon = (b.lon - a.lon) * rad;
  const h = Math.sin(dLat / 2) ** 2 +
            Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

/**
 * Watches the location while the page is open. A website cannot report location
 * when it is closed — that is the main difference from the native iPhone app.
 */
export function watchLocation(onPos, onError) {
  if (!("geolocation" in navigator)) {
    onError("הדפדפן לא תומך במיקום");
    return null;
  }
  return navigator.geolocation.watchPosition(
    p => onPos({ lat: p.coords.latitude, lon: p.coords.longitude, accuracy: p.coords.accuracy, time: p.timestamp }),
    err => onError(err.code === 1 ? "לא אושרה גישה למיקום" : "המיקום לא זמין כרגע"),
    { enableHighAccuracy: true, maximumAge: 10000, timeout: 20000 }
  );
}
