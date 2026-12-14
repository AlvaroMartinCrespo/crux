# CRUX — Lista de tareas

Derivada de `SPEC.md`. Se marca con `[x]` lo que está hecho y con `~~tachado~~` si se descarta.
Cada tarea es lo bastante pequeña para hacerse en una sola sesión.

**Progreso:** Fase 0 completada · Fase 1: hechas 1.1–1.21 y 1.42 (descarga en primer plano; `child_process` en vez de `execa`, `node:sqlite`) · siguiente: 1.22 (daemon)

---

## Fase 0 — Esqueleto del proyecto (primer paso)

- [x] 0.1 Crear carpeta `crux/` y `package.json` (ESM, bin `crux`)
- [x] 0.2 Configurar TypeScript (`tsconfig.json`)
- [x] 0.3 Crear estructura de carpetas de `src/` según SPEC §10
- [x] 0.4 CLI mínimo con Commander: `crux [target]`, `-o`, `--version`, `--help`
- [x] 0.5 Subcomandos `crux daemon start|stop|status` (solo stubs)
- [x] 0.6 `README.md` para GitHub
- [x] 0.7 `.gitignore` y `LICENSE`
- [x] 0.8 Carpeta `temp/` con `SPEC.md` y `TASKS.md`
- [x] 0.9 Comprobar que compila y que `crux --help` funciona

---

## Fase 1 — MVP

### 1A. Base técnica
- [x] 1.1 Inicializar repositorio git y primer commit
- [x] 1.2 Añadir ESLint + Prettier
- [x] 1.3 Añadir Vitest y un primer test de humo
- [x] 1.4 Módulo `config/`: esquema Zod y valores por defecto
- [x] 1.5 Detectar carpeta de Descargas según el sistema operativo
- [x] 1.6 Leer/escribir fichero de configuración del usuario

### 1B. Detección de enlaces
- [x] 1.7 `utils/link-parser.ts`: clasificar entrada (http, https, ftp, sftp, magnet, .torrent, mega)
- [x] 1.8 Tests del parser de enlaces
- [x] 1.9 Extraer nombre de archivo desde URL / cabeceras

### 1C. Motor aria2
- [x] 1.10 Detectar si `aria2c` está instalado y mostrar instrucciones si falta
- [x] 1.11 Lanzar `aria2c --enable-rpc` como proceso hijo (con `execa`)
- [x] 1.12 Cliente RPC de aria2 (JSON-RPC sobre HTTP/WebSocket)
- [x] 1.13 Operaciones: `addUri`, `pause`, `unpause`, `remove`, `tellStatus`, `tellActive`
- [x] 1.14 Capa `engines/` con interfaz común (`DownloadEngine`) para futuros adaptadores

### 1D. Núcleo
- [x] 1.15 `core/download-manager.ts`: añadir, pausar, reanudar, cancelar
- [x] 1.16 `core/event-manager.ts`: eventos de progreso y cambio de estado
- [x] 1.17 Modelo de estados de descarga (active, paused, completed, failed, queued)

### 1E. Persistencia
- [x] 1.18 SQLite: `storage/database.ts` y migraciones
- [x] 1.19 Repositorio de descargas (CRUD)
- [x] 1.20 Guardar historial de operaciones
- [x] 1.21 Recuperar estado al arrancar

### 1F. Daemon
- [ ] 1.22 Proceso daemon independiente con socket local (IPC)
- [ ] 1.23 `crux daemon start|stop|status` reales
- [ ] 1.24 Arranque automático del daemon al ejecutar `crux`
- [ ] 1.25 Evitar duplicar motores si se abre CRUX varias veces

### 1G. TUI
- [ ] 1.26 Instalar Ink + React y pantalla "hola mundo"
- [ ] 1.27 Componente `Header`
- [ ] 1.28 Componente `Tabs` (All / Active / Paused / Completed / Failed)
- [ ] 1.29 Componente `DownloadTable` con barra de progreso
- [ ] 1.30 Componente `StatusBar` (activas, descargado, velocidad total)
- [ ] 1.31 Componente `Footer` con atajos
- [ ] 1.32 Navegación con flechas y selección resaltada
- [ ] 1.33 Espacio: pausar/reanudar la selección
- [ ] 1.34 Pantalla de detalles (Enter)
- [ ] 1.35 Diálogo de confirmación genérico
- [ ] 1.36 Menú de eliminación `D` (4 variantes de SPEC §4)
- [ ] 1.37 Diálogo "Nueva descarga" (`N`)
- [ ] 1.38 Actualización en tiempo real sin parpadeo
- [ ] 1.39 Adaptación al tamaño de la terminal

### 1H. Integración final del MVP
- [ ] 1.40 `crux URL` añade la descarga y abre la TUI
- [ ] 1.41 `crux` a secas abre el panel principal
- [x] 1.42 Opción `-o` para carpeta de destino
- [ ] 1.43 Prueba manual completa: descargar, pausar, reanudar, cancelar, cerrar y reabrir

---

## Fase 2 — Gestión avanzada

- [ ] 2.1 Soporte `.torrent`
- [ ] 2.2 Soporte magnet
- [ ] 2.3 Vista de detalles de torrent (peers, seeds, conexiones)
- [ ] 2.4 Descargas multiarchivo y progreso por archivo
- [ ] 2.5 Selección de archivos individuales en un torrent
- [ ] 2.6 Límite de velocidad global
- [ ] 2.7 Límite de velocidad por descarga
- [ ] 2.8 Cola de descargas con máximo simultáneo
- [ ] 2.9 Prioridades
- [ ] 2.10 Reintentos automáticos
- [ ] 2.11 Cambiar destino de una descarga existente
- [ ] 2.12 Carpeta específica para torrents

---

## Fase 3 — Gestión de archivos

- [ ] 3.1 `archive/detector.ts`: extensión + magic bytes
- [ ] 3.2 Extractor con 7-Zip / UnRAR / tar vía `execa`
- [ ] 3.3 Protección Zip Slip y symlinks peligrosos
- [ ] 3.4 Menú contextual de archivos completados
- [ ] 3.5 Extract here / new folder / choose destination
- [ ] 3.6 Listar contenido antes de extraer
- [ ] 3.7 Seleccionar archivos concretos a extraer
- [ ] 3.8 Barra de progreso de extracción y cancelación
- [ ] 3.9 Prevención de sobrescrituras
- [ ] 3.10 Archivos con contraseña
- [ ] 3.11 Detección de errores de integridad
- [ ] 3.12 `archive/iso-manager.ts`: montar y extraer ISO (macOS primero)
- [ ] 3.13 Descompresión automática opcional

---

## Fase 4 — Integraciones

- [ ] 4.1 Interfaz de adaptadores externos
- [ ] 4.2 Adaptador MEGA
- [ ] 4.3 Otros servicios de almacenamiento
- [ ] 4.4 Integraciones multimedia
- [ ] 4.5 Protocolos adicionales

---

## Fase 5 — Pulido y distribución

- [ ] 5.1 Pantalla de configuración (`S`) completa
- [ ] 5.2 Notificaciones al completar
- [ ] 5.3 Optimizar uso de CPU y memoria en reposo
- [ ] 5.4 Soporte Linux y Windows
- [ ] 5.5 Detección de dependencias en instalación
- [ ] 5.6 Fórmula de Homebrew
- [ ] 5.7 Documentación completa
- [ ] 5.8 Pruebas de recuperación y estabilidad
- [ ] 5.9 Publicación en npm
