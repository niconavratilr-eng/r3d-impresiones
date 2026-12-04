#!/usr/bin/env python3
"""Analizador de STL de R3D.

Uso:  python3 analizar.py archivo.stl [archivo2.3mf ...] [--perfil perfil-pla.ini] [--json]

Para cada archivo:
  - medidas (mm), volumen y si entra en la cama;
  - lo lamina con PrusaSlicer usando el perfil de R3D -> gramos y tiempo reales;
  - calcula costo y precio sugerido con la misma fórmula que Notion;
  - genera una vista previa PNG al lado del archivo.
"""
import json, math, re, subprocess, sys, tempfile
from pathlib import Path

import trimesh

# --- Parámetros de precio (los mismos que la fórmula de Notion) ---
P = dict(
    precio_kg=33000,          # ARS por kilo de PLA
    falla=0.07,               # 7 % de fallas y purgas (sobre filamento, luz y máquina)
    watts=150,                # consumo medio de la impresora
    precio_kwh=250,           # ARS por kWh
    precio_impresora=1_500_000,
    vida_util_horas=5000,
    mantenimiento_hora=150,   # ARS por hora (repuestos, boquillas, PEI)
    minutos_trabajo=10,       # preparar, sacar de la cama, limpiar
    valor_hora_trabajo=8000,  # ARS por hora de trabajo de ustedes
    packaging=300,            # bolsita, caja o tarjeta por pieza
    multiplicador=2.0,        # precio = costo x 2 (50 % de margen)
)
CAMA = (256, 256, 256)  # mm, a ajustar con la impresora real


def costo(g, h):
    p = P
    maquina = g * p['precio_kg'] / 1000 + h * p['watts'] / 1000 * p['precio_kwh'] \
        + h * (p['precio_impresora'] / p['vida_util_horas'] + p['mantenimiento_hora'])
    return round(maquina / (1 - p['falla']) + p['minutos_trabajo'] / 60 * p['valor_hora_trabajo'] + p['packaging'])


def precio(c):
    v = c * P['multiplicador']
    return math.ceil(v / 100) * 100 - 10 if v < 2000 else math.ceil((v + 100) / 1000) * 1000 - 100


def horas(txt):
    d = dict(re.findall(r'(\d+)\s*([dhms])', txt))
    return (int(d.get('d', 0)) * 24 + int(d.get('h', 0)) + int(d.get('m', 0)) / 60 + int(d.get('s', 0)) / 3600)


def laminar(path, perfil):
    with tempfile.TemporaryDirectory() as tmp:
        out = Path(tmp) / 'out.gcode'
        r = subprocess.run(['prusa-slicer', '--export-gcode', '--load', str(perfil), '--center', f'{CAMA[0]/2},{CAMA[1]/2}',
                            '--ensure-on-bed', '-o', str(out), str(path)], capture_output=True, text=True, timeout=900)
        if not out.exists():
            raise RuntimeError(r.stderr[-500:] or r.stdout[-500:])
        g = out.read_text(errors='ignore')
    gramos = float(re.search(r'; total filament used \[g\] = ([\d.]+)', g).group(1))
    t = re.search(r'; estimated printing time \(normal mode\) = (.+)', g).group(1)
    return gramos, horas(t), t.strip()


def vista_previa(mesh, png):
    import matplotlib
    matplotlib.use('Agg')
    import matplotlib.pyplot as plt
    from mpl_toolkits.mplot3d.art3d import Poly3DCollection
    m = mesh.copy()
    if len(m.faces) > 60000:
        m = m.simplify_quadric_decimation(face_count=60000) if hasattr(m, 'simplify_quadric_decimation') else m
    fig = plt.figure(figsize=(4, 4), dpi=150)
    ax = fig.add_subplot(111, projection='3d')
    tri = m.vertices[m.faces]
    n = m.face_normals
    luz = (n @ [0.4, -0.5, 0.75]).clip(0, 1) * 0.65 + 0.3
    cols = [(1.0 * l, 0.48 * l, 0.24 * l) for l in luz]  # naranja R3D sombreado
    ax.add_collection3d(Poly3DCollection(tri, facecolors=cols, edgecolor='none'))
    lo, hi = m.bounds
    c = (lo + hi) / 2; r = (hi - lo).max() / 2
    ax.set_xlim(c[0] - r, c[0] + r); ax.set_ylim(c[1] - r, c[1] + r); ax.set_zlim(c[2] - r, c[2] + r)
    ax.view_init(elev=25, azim=-55); ax.set_axis_off()
    plt.tight_layout(); fig.savefig(png, transparent=False, facecolor='white'); plt.close(fig)


def analizar(path, perfil):
    path = Path(path)
    mesh = trimesh.load(path, force='mesh')
    ext = mesh.extents
    entra = all(e <= c for e, c in zip(sorted(ext[:2]) + [ext[2]], sorted(CAMA[:2]) + [CAMA[2]]))
    gramos, hs, ttxt = laminar(path, perfil)
    c = costo(gramos, hs)
    png = path.with_suffix('.png')
    try:
        vista_previa(mesh, png)
    except Exception:
        png = None
    return dict(archivo=path.name, medidas_mm=[round(x, 1) for x in ext], volumen_cm3=round(mesh.volume / 1000, 1),
                cerrado=bool(mesh.is_watertight), entra_en_la_cama=entra, gramos=round(gramos, 1), horas=round(hs, 2),
                tiempo=ttxt, costo=c, precio_sugerido=precio(c), vista_previa=str(png) if png else None)


if __name__ == '__main__':
    args = sys.argv[1:]
    perfil = Path(__file__).with_name('perfil-pla.ini')
    if '--perfil' in args:
        i = args.index('--perfil'); perfil = Path(args[i + 1]); del args[i:i + 2]
    como_json = '--json' in args
    args = [a for a in args if a != '--json']
    res = [analizar(a, perfil) for a in args]
    if como_json:
        print(json.dumps(res, ensure_ascii=False, indent=1))
    else:
        for r in res:
            print(f"{r['archivo']}: {r['medidas_mm'][0]}×{r['medidas_mm'][1]}×{r['medidas_mm'][2]} mm · "
                  f"{r['gramos']} g · {r['tiempo']} · costo ${r['costo']:,} · precio ${r['precio_sugerido']:,}"
                  .replace(',', '.') + ('' if r['entra_en_la_cama'] else ' · ¡NO ENTRA EN LA CAMA!'))
