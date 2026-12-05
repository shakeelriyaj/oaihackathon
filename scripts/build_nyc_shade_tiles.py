"""Tile the public NYC building footprint shapefile for browser-side shadow estimates."""
import argparse
from collections import Counter, defaultdict
import gzip
import json
import math
from pathlib import Path
import struct

import shapefile

TILE = 0.02
SCALE = 500_000


def longitude_latitude_ring(raw):
    points = []
    for lon, lat in raw:
        pair = (lon, lat)
        if not points or points[-1] != pair:
            points.append(pair)
    if len(points) < 3:
        return None
    if points[0] != points[-1]:
        points.append(points[0])
    if len(points) < 4:
        return None
    origin_lon, origin_lat = points[0]
    signed = sum(
        (x1-origin_lon)*(y2-origin_lat) - (x2-origin_lon)*(y1-origin_lat)
        for (x1, y1), (x2, y2) in zip(points, points[1:])
    )
    # ESRI polygon exterior rings run clockwise. The shade model uses the exterior shell.
    return points if signed < 0 else None


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("footprints_zip", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    records = defaultdict(bytearray)
    counts = Counter()
    with shapefile.Reader(str(args.footprints_zip)) as file:
        for item in file.iterShapeRecords(fields=["HEIGHTROOF"]):
            roof_feet = item.record.HEIGHTROOF
            if roof_feet is None or roof_feet <= 0:
                continue
            height = min(65535, round(roof_feet * 0.3048 * 10))
            if height <= 0:
                continue
            points = item.shape.points
            offsets = list(item.shape.parts) + [len(points)]
            for start, end in zip(offsets, offsets[1:]):
                ring = longitude_latitude_ring(points[start:end])
                if not ring:
                    continue
                x = math.floor(ring[0][0] / TILE)
                y = math.floor(ring[0][1] / TILE)
                lon0 = x * TILE
                lat0 = y * TILE
                packed = [(round((lat-lat0)*SCALE), round((lon-lon0)*SCALE)) for lon,lat in ring]
                unique = [point for k, point in enumerate(packed) if k == 0 or point != packed[k-1]]
                if len(unique) < 4:
                    continue
                packed = [value for pair in unique for value in pair]
                assert len(unique) <= 65535 and min(packed) >= -32768 and max(packed) <= 32767
                key = f"{x}_{y}"
                records[key] += struct.pack(f"<HH{len(packed)}h", height, len(unique), *packed)
                counts[key] += 1
    assert sum(counts.values()) > 950_000
    for key, record in records.items():
        with (args.output / f"{key}.bin.gz").open("wb") as file:
            with gzip.GzipFile(filename="", mode="wb", fileobj=file, mtime=0, compresslevel=6) as packed:
                packed.write(struct.pack("<3I", 0x43525348, 1, counts[key]))
                packed.write(record)
    (args.output / "index.json").write_text(json.dumps({
        "size": TILE, "scale": SCALE, "tiles": sorted(counts),
        "source": "NYC Office of Technology and Innovation building footprint layer",
        "sourceUrl": "https://services2.arcgis.com/IsDCghZ73NgoYoz5/ArcGIS/rest/services/NYC_Building_Footprint/FeatureServer/0",
    }, separators=(",", ":")) + "\n")
    print(f"{sum(counts.values()):,} footprints in {len(counts)} tiles")


if __name__ == "__main__":
    main()
