#!/usr/bin/env python3
"""Offline verification of CI-only Dockerfile transformation."""
import importlib.util
from pathlib import Path
import unittest

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("adapter", HERE / "build-ci-image.py")
adapter = importlib.util.module_from_spec(spec)
spec.loader.exec_module(adapter)


class ImageAdapterTests(unittest.TestCase):
    def test_exact_recipe_preserved(self):
        for name, stages in adapter.STAGES.items():
            with self.subTest(name=name):
                source = (adapter.ROOT / name).read_bytes().decode("utf-8")
                rendered = adapter.render(name, source)
                expected = source
                for base, stage in stages:
                    expected = expected.replace(
                        f"FROM {base} AS {stage}",
                        f"FROM public.ecr.aws/docker/library/node@sha256:{adapter.BASES[base]} AS {stage}", 1)
                self.assertEqual(rendered, expected)
                self.assertEqual(rendered.count("FROM public.ecr.aws/docker/library/node@sha256:"), len(stages))
                self.assertEqual((adapter.ROOT / name).read_bytes().decode("utf-8"), source)

    def test_reject_changed_stage_structure(self):
        source = "FROM node:22-alpine AS builder\nFROM node:22-alpine AS runner\n"
        for candidate in (source.replace("node:22-alpine", "node:24", 1),
                          source + "FROM scratch AS extra\n",
                          source.replace(" AS builder", " AS other"),
                          "FROM node:22-alpine AS runner\n",
                          source.replace("FROM ", "from ", 1),
                          "# syntax=docker/dockerfile:1\n" + source):
            with self.subTest(candidate=candidate), self.assertRaises(ValueError):
                adapter.render("Dockerfile.api", candidate)

    def test_non_from_text_not_rewritten(self):
        source = "FROM node:22-alpine AS builder\nRUN echo node:22-alpine\nFROM node:22-alpine AS runner\n"
        self.assertIn("RUN echo node:22-alpine\n", adapter.render("Dockerfile.api", source))


if __name__ == "__main__":
    unittest.main()
