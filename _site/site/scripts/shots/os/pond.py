"""A lotus on a pond, built petal by petal in Blender."""

import bpy
import math
import random

PINK = ((1.00, 0.80, 0.66), (0.90, 0.10, 0.26))
GREEN = ((0.03, 0.17, 0.09), (0.10, 0.34, 0.14))
GOLDEN_ANGLE = 2.399  # radians: no two stamens stand in line


def petal(name, length, width, lean, cup):
    """One petal: a sheet that widens, bends upward and closes at the tip."""
    verts, faces = [], []
    for i in range(15):
        along = i / 14
        half = width * math.sin(math.pi * min(1, along * 0.93 + 0.05)) ** 0.78
        bend = lean + 0.3 * along ** 1.6
        for j in range(9):
            across = j / 4 - 1
            lift = cup * across ** 2 * half
            y = along * length * math.cos(bend) - lift * math.sin(bend)
            z = along * length * math.sin(bend) + lift * math.cos(bend)
            verts.append((across * half, y, z))

    for i in range(14):
        for j in range(8):
            a = i * 9 + j
            faces.append((a, a + 1, a + 10, a + 9))

    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(verts, [], faces)
    return bpy.data.objects.new(name, mesh)


def bloom(at, size, opened):
    """Five rings of petals, the outer ones lying on the water."""
    rings = [
        # petals, length, width, lean
        (7, 1.90, 0.50, 0.10),
        (9, 1.95, 0.54, 0.42),
        (9, 1.85, 0.52, 0.78),
        (8, 1.60, 0.46, 1.08),
        (6, 1.30, 0.38, 1.32),
    ]
    for ring, (count, length, width, lean) in enumerate(rings):
        lean += (1 - opened) * (1.38 - lean)
        for i in range(count):
            leaf = petal(f"Lotus.{ring}.{i}", length, width, lean, cup=0.45)
            leaf.rotation_euler.z = i / count * math.tau + ring * 0.37
            leaf.location = at
            leaf.scale = (size, size, size)
            bpy.context.scene.collection.objects.link(leaf)


random.seed(4)
bloom((0.0, 0.0, 0.12), size=1.00, opened=1.0)
bloom((-2.7, 1.5, 0.55), size=0.62, opened=0.12)
