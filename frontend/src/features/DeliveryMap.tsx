import { useEffect, useRef } from "react";
import L from "leaflet";
import "leaflet/dist/leaflet.css";

export type MapPoint = { latitude: number; longitude: number };

type Props = {
  center: MapPoint;
  point: MapPoint | null;
  onSelect?: (point: MapPoint) => void;
};

export default function DeliveryMap({ center, point, onSelect }: Props) {
  const elementRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  const markerRef = useRef<L.CircleMarker | null>(null);
  const onSelectRef = useRef(onSelect);
  onSelectRef.current = onSelect;

  useEffect(() => {
    if (!elementRef.current) return;
    const map = L.map(elementRef.current).setView([center.latitude, center.longitude], 14);
    L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 19,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
    }).addTo(map);
    map.on("click", (event) => {
      onSelectRef.current?.({
        latitude: Number(event.latlng.lat.toFixed(6)),
        longitude: Number(event.latlng.lng.toFixed(6)),
      });
    });
    mapRef.current = map;
    return () => {
      map.remove();
      mapRef.current = null;
      markerRef.current = null;
    };
  }, [center.latitude, center.longitude]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    markerRef.current?.remove();
    markerRef.current = point
      ? L.circleMarker([point.latitude, point.longitude], {
        radius: 9,
        color: "#fff",
        weight: 3,
        fillColor: "#b86f4b",
        fillOpacity: 1,
      }).addTo(map)
      : null;
    if (point) map.panTo([point.latitude, point.longitude]);
  }, [point]);

  return <div className="delivery-map" ref={elementRef} role="application" aria-label="Mapa para seleccionar la ubicación" />;
}
