"""Rasterize the NYC DEP current-sea-level moderate stormwater scenario."""
import argparse
import gzip
import json
import math
from pathlib import Path
import struct

from affine import Affine
from rasterio.features import rasterize


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("geojson", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    features = json.loads(args.geojson.read_text())["features"]
    west, east, south, north, step = -74.27, -73.68, 40.49, 40.93, 0.00015
    width = math.ceil((east-west)/step)
    height = math.ceil((north-south)/step)
    assert {feature["properties"]["Flooding_Category"] for feature in features} == {1, 2}
    shapes = sorted([(feature["geometry"], feature["properties"]["Flooding_Category"]) for feature in features], key=lambda item: item[1])
    grid = rasterize(
        shapes, out_shape=(height,width), transform=Affine(step,0,west,0,-step,north),
        all_touched=True, dtype="uint8",
    )
    with args.output.open("wb") as file:
        with gzip.GzipFile(filename="", mode="wb", fileobj=file, mtime=0) as archive:
            archive.write(struct.pack("<4I3d", 0x4352464c, 1, width, height, west, north, step))
            archive.write(grid.tobytes())
    print(f"{width}×{height}, {(grid == 1).sum():,} nuisance and {(grid == 2).sum():,} deep-flood cells")


if __name__ == "__main__":
    main()
