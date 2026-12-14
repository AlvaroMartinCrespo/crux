<div align="center">

# CRUX

**Everything you download, one terminal.**

Un gestor universal de descargas con interfaz interactiva (TUI), construido para vivir dentro de tu terminal.

![status](https://img.shields.io/badge/status-early%20development-orange)
![node](https://img.shields.io/badge/node-%3E%3D20-339933)
![license](https://img.shields.io/badge/license-MIT-blue)

</div>

---

> **Estado del proyecto:** en desarrollo temprano (v0.0.1). Ahora mismo solo existe el esqueleto del CLI.
> Todo lo descrito en este README como "objetivo" aún no está implementado. Consulta la [hoja de ruta](#hoja-de-ruta).

## ¿Qué es CRUX?

CRUX centraliza todas tus descargas en una única aplicación ligera y rápida, sin gestores gráficos independientes. Escribes un enlace y CRUX se encarga del resto:

```bash
crux https://example.com/archivo.zip
```

CRUX identificará el tipo de descarga (HTTP, FTP, torrent, magnet…), elegirá el motor adecuado, empezará a descargar y abrirá un panel interactivo donde ver y gestionar todo en tiempo real.

No hace falta indicar si es un archivo, un torrent o un magnet:

```bash
crux archivo.torrent
crux "magnet:?xt=urn:btih:..."
crux https://example.com/archivo.iso
crux https://mega.nz/...
```

Para abrir el panel sin iniciar una descarga:

```bash
crux
```

## Objetivos

- **Interfaz TUI moderna** con navegación por teclado, barras de progreso y actualización en tiempo real.
- **Motor aria2** (vía RPC) para HTTP, HTTPS, FTP, SFTP y BitTorrent.
- **Torrents y magnets** con peers, seeds, multiarchivo y selección de archivos.
- **Descompresión integrada**: ZIP, RAR, 7Z, TAR, GZIP, BZIP2, XZ e ISO, con protección frente a Zip Slip.
- **Daemon en segundo plano**: cierra la interfaz o la terminal y las descargas continúan.
- **Persistencia**: historial y estado en SQLite, recuperables tras reiniciar.
- **Modular**: nuevos motores y servicios (por ejemplo MEGA) sin tocar el núcleo.
- **Multiplataforma**: macOS, Linux y Windows.

### Atajos previstos en la TUI

| Tecla     | Acción                                        |
| --------- | --------------------------------------------- |
| `↑` / `↓` | Seleccionar descarga                          |
| `Enter`   | Ver detalles / acciones                       |
| `Espacio` | Pausar o reanudar                             |
| `D`       | Opciones de eliminación                       |
| `A`       | Menú de acciones                              |
| `N`       | Nueva descarga                                |
| `S`       | Configuración                                 |
| `?`       | Ayuda                                         |
| `Q`       | Salir (las descargas siguen en segundo plano) |

## Instalación (desarrollo)

Requisitos: [Node.js](https://nodejs.org) 22.13 o superior.

```bash
git clone https://github.com/<tu-usuario>/crux.git
cd crux
npm install
npm run build
node dist/cli/index.js --help
```

Modo desarrollo, sin compilar:

```bash
npm run dev -- --help
npm run dev -- https://example.com/archivo.zip -o ~/Documents
```

Para usar el comando `crux` globalmente durante el desarrollo:

```bash
npm link
crux --help
```

> En fases posteriores será necesario tener [aria2](https://aria2.github.io/) instalado (`brew install aria2` en macOS).

## Desarrollo

| Comando             | Qué hace                                                |
| ------------------- | ------------------------------------------------------- |
| `npm run dev`       | Ejecuta el CLI sin compilar (`tsx`)                     |
| `npm run build`     | Compila a `dist/`                                       |
| `npm run typecheck` | Comprueba tipos (incluye `tests/`)                      |
| `npm run lint`      | Analiza el código con ESLint (`lint:fix` para arreglar) |
| `npm run format`    | Formatea con Prettier (`format:check` solo comprueba)   |
| `npm test`          | Ejecuta los tests con Vitest (`test:watch` en vivo)     |
| `npm run check`     | Typecheck + lint + formato + tests, todo de una vez     |

> **TypeScript 6.0:** el proyecto usa TypeScript `~6.0` y no 7.x porque `typescript-eslint` todavía no es compatible con el compilador nativo de TypeScript 7 (no expone la API de JavaScript que necesita). Se podrá subir cuando lo soporte.

## Uso

```text
crux [options] [command] [target]

Arguments:
  target              URL, magnet link o archivo .torrent

Options:
  -v, --version       muestra la versión
  -o, --output <dir>  carpeta de destino para esta descarga
  -h, --help          muestra la ayuda

Commands:
  daemon start|stop|status   gestiona el daemon en segundo plano
```

## Stack

| Tecnología           | Responsabilidad                           |
| -------------------- | ----------------------------------------- |
| Node.js + TypeScript | Runtime y lenguaje                        |
| Ink / React          | Interfaz de terminal                      |
| aria2                | Motor de descargas                        |
| SQLite               | Historial y persistencia                  |
| Commander.js         | Parseo de comandos                        |
| Zod                  | Validación de configuración               |
| execa                | Ejecución segura de herramientas externas |

## Estructura del proyecto

```text
crux/
├── src/
│   ├── cli/        # Punto de entrada y comandos
│   ├── tui/        # Interfaz Ink/React (componentes, pantallas, hooks)
│   ├── core/       # Gestor de descargas, colas, tareas y eventos
│   ├── engines/    # Motor aria2 y adaptadores externos
│   ├── archive/    # Detección, extracción y gestión de ISO
│   ├── storage/    # SQLite y repositorios
│   ├── daemon/     # Proceso en segundo plano
│   ├── config/     # Configuración y validación
│   └── utils/
├── tests/
├── package.json
└── tsconfig.json
```

## Hoja de ruta

- [x] **Fase 0** — Esqueleto del proyecto y CLI mínimo
- [ ] **Fase 1 — MVP:** `crux URL`, HTTP/HTTPS con aria2, TUI en tiempo real, pausar/reanudar/cancelar, historial persistente, daemon
- [ ] **Fase 2 — Gestión avanzada:** BitTorrent y magnet, peers, multiarchivo, límites de velocidad, colas y prioridades, reintentos
- [ ] **Fase 3 — Archivos:** detección y extracción de comprimidos, menú contextual, ISO, prevención de sobrescrituras
- [ ] **Fase 4 — Integraciones:** MEGA y otros servicios de almacenamiento
- [ ] **Fase 5 — Pulido y distribución:** multiplataforma, Homebrew, documentación y pruebas de estabilidad

## Contribuir

El proyecto está en fase muy inicial. Las ideas y los issues son bienvenidos; los pull requests se abrirán cuando el MVP esté estable.

## Licencia

[MIT](./LICENSE)
