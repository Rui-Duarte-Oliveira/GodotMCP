# Bundled Godot manuals

This production corpus contains unmodified reStructuredText manual pages from the official [Godot documentation repository](https://github.com/godotengine/godot-docs). It is bundled so documentation search and exact-section reads work without network access. Generated class-reference pages and non-text assets are excluded; exact API answers come from the selected installed Godot build.

- Godot 4.7: commit `4b404adc7c3a4eb7b5392bed8833cdc52f164338`, 517 pages, license SHA-256 `e6bc9e9c474700b708f568bac9e5a8a9bcb2b1dad53442f5ba449fcb848b8e76`.
- Godot 4.6: commit `b10b7ed373c2d15555186914b82e167169b5b87b`, 502 pages, license SHA-256 `e6bc9e9c474700b708f568bac9e5a8a9bcb2b1dad53442f5ba449fcb848b8e76`.

License: **Creative Commons Attribution 3.0 (CC BY 3.0)**. Attribution: **Juan Linietsky, Ariel Manzur and the Godot community**. The exact upstream license texts are stored under `licenses/`; each page records its source URL, commit, content hash, license, and attribution in `catalog.json`.

Corpus content-manifest SHA-256: `3fde888fcd98f22b3d3a1c79d2c8d0c60503fe56479e661b3a3413db277238dd`.

## Import option names

`import-options.json` contains enum labels extracted by `scripts/import-options.mjs` from the [Godot Engine importers](https://github.com/godotengine/godot/tree/4.7.2-stable/editor/import) at 4.6.1-stable and 4.7.2-stable. See [Godot's MIT license](licenses/godot-engine.txt).
