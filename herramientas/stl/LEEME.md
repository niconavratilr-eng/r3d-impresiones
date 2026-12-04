# Analizador de STL de R3D

Lo usa Claude para sacar medidas, gramos, tiempo, costo y precio sugerido de un modelo.

```
apt-get install prusa-slicer          # laminador por línea de comandos
pip install trimesh manifold3d fast_simplification matplotlib
python3 analizar.py modelo.stl [otro.3mf ...] [--json]
```

- `perfil-pla.ini`: perfil genérico (cama 256 mm, boquilla 0,4, capa 0,2, 2 paredes, 15 % gyroid).
  Ajustarlo cuando tengan la impresora nueva.
- Los parámetros de precio están arriba de `analizar.py` y son los mismos que la fórmula
  "Costo estimado" / "Precio sugerido" de Notion (Productos y Galería STL).
