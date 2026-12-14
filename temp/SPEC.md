# CRUX — Universal Terminal Download Manager

## 1. Descripción del proyecto

**CRUX** es un gestor universal de descargas integrado completamente en la terminal, con una interfaz visual interactiva (TUI).

Su objetivo es centralizar todas las descargas del ordenador en una única aplicación ligera, rápida y eficiente, eliminando la necesidad de utilizar gestores de descargas con interfaces gráficas independientes.

CRUX permitirá descargar archivos mediante enlaces convencionales, torrents, enlaces magnet y servicios compatibles de almacenamiento externo.

La aplicación mostrará todas las descargas en tiempo real y permitirá gestionarlas directamente desde la terminal mediante navegación por teclado, selección de elementos y acciones contextuales.

No debe ser una simple colección de comandos: debe sentirse como una aplicación de escritorio, pero funcionando íntegramente dentro de la terminal.

---

## 2. Experiencia de usuario y funcionamiento principal

### 2.1. Iniciar una descarga

El funcionamiento debe ser extremadamente sencillo.

El usuario podrá abrir su terminal y escribir:

```bash
crux https://example.com/archivo.zip
```

CRUX deberá:

1. Analizar automáticamente el enlace proporcionado.
2. Identificar el protocolo o tipo de descarga.
3. Seleccionar el motor de descarga correspondiente.
4. Obtener el nombre del archivo cuando sea posible.
5. Iniciar la descarga automáticamente.
6. Abrir la interfaz interactiva de CRUX.
7. Mostrar la nueva descarga junto al resto de descargas activas.

El usuario no tendrá que especificar si está descargando un archivo HTTP, un torrent o un enlace magnet.

También podrá introducir directamente:

```bash
crux archivo.torrent
crux "magnet:?xt=urn:btih:..."
crux https://example.com/archivo.iso
crux https://mega.nz/...
```

Los servicios externos como MEGA deberán implementarse mediante integraciones específicas, ya que no todos los enlaces pueden gestionarse directamente con aria2.

### 2.2. Abrir CRUX sin iniciar una descarga

También deberá poder ejecutarse simplemente:

```bash
crux
```

Esto abrirá directamente el panel principal con todas las descargas, tanto activas como pausadas, completadas o fallidas.

---

## 3. Interfaz visual de terminal (TUI)

La interfaz será el elemento principal del proyecto.

Debe tener una apariencia moderna, minimalista, limpia y profesional, utilizando colores, bordes, indicadores de progreso y navegación intuitiva.

La interfaz debe actualizarse automáticamente en tiempo real, sin necesidad de ejecutar comandos adicionales.

### 3.1. Panel principal

La pantalla principal mostrará todas las descargas organizadas en una lista.

Ejemplo conceptual:

```text
┌─────────────────────────────────────────────────────────────────────┐
│ CRUX                                      DOWNLOAD MANAGER v1.0      │
├─────────────────────────────────────────────────────────────────────┤
│                                                                     │
│  ALL DOWNLOADS   ACTIVE (2)   PAUSED (1)   COMPLETED (8)   FAILED   │
│                                                                     │
├─────────────────────────────────────────────────────────────────────┤
│                                                                     │
│  NAME                  SIZE       PROGRESS       SPEED      STATUS  │
│                                                                     │
│  > Ubuntu.iso          5.2 GB     ███████░░░ 72%  18 MB/s    DOWN    │
│    Windows.zip         2.4 GB     █████░░░░░ 45%  12 MB/s    DOWN    │
│    Fedora.torrent      8.1 GB     ████████░░ 84%  0 MB/s     PAUSED │
│    Photo-pack.rar      850 MB     ██████████ 100%  --        DONE   │
│    Backup.zip          1.2 GB     ██████████ 100%  --        DONE   │
│                                                                     │
├─────────────────────────────────────────────────────────────────────┤
│  ACTIVE: 2     DOWNLOADED: 12.4 GB     SPEED: 30 MB/s               │
├─────────────────────────────────────────────────────────────────────┤
│                                                                     │
│  [ENTER] Details   [SPACE] Pause/Resume   [D] Delete   [A] Actions  │
│  [N] New Download  [S] Settings             [?] Help   [Q] Quit     │
│                                                                     │
└─────────────────────────────────────────────────────────────────────┘
```

La representación es orientativa. El diseño definitivo deberá adaptarse al tamaño de la terminal.

### 3.2. Navegación

El usuario podrá desplazarse por las descargas utilizando:

- Flecha arriba: seleccionar descarga anterior.
- Flecha abajo: seleccionar descarga siguiente.
- Enter: abrir detalles de la descarga seleccionada.
- Espacio: pausar o reanudar.
- D: abrir opciones de eliminación.
- A: abrir menú de acciones.
- N: añadir una nueva descarga.
- S: acceder a configuración.
- Q: salir de la interfaz.

La descarga seleccionada deberá distinguirse visualmente del resto.

Las acciones se ejecutarán sobre el elemento seleccionado, sin necesidad de escribir su identificador.

### 3.3. Actualización en tiempo real

La interfaz deberá mostrar:

- Porcentaje de descarga.
- Tamaño descargado.
- Tamaño total.
- Velocidad actual.
- Tiempo estimado restante.
- Estado de la descarga.
- Número de conexiones o peers cuando corresponda.
- Progreso de cada archivo en descargas torrent.

La información deberá actualizarse periódicamente sin bloquear la navegación ni provocar parpadeos en la terminal.

---

## 4. Acciones disponibles sobre cada descarga

Al seleccionar una descarga y pulsar Enter o A, se abrirá un menú contextual.

Las acciones dependerán del estado de la descarga.

### Descargas activas

- Pausar descarga.
- Cancelar descarga.
- Ver detalles.
- Cambiar prioridad.
- Cambiar ubicación de destino.
- Limitar velocidad.
- Copiar enlace original.

### Descargas pausadas

- Reanudar.
- Cancelar.
- Ver detalles.
- Cambiar prioridad.
- Cambiar ubicación.

### Descargas completadas

- Abrir ubicación del archivo.
- Abrir archivo.
- Descomprimir.
- Mover archivo.
- Eliminar archivo descargado.
- Eliminar registro del historial.
- Ver información del archivo.

### Descargas fallidas

- Reintentar.
- Eliminar registro.
- Ver motivo del error.
- Modificar configuración de descarga.

### Eliminación de descargas

Debe existir una diferencia clara entre:

1. Eliminar una descarga del historial.
2. Cancelar una descarga y conservar el archivo parcial.
3. Cancelar una descarga y eliminar los archivos parciales.
4. Eliminar un archivo que ya se ha descargado completamente.

CRUX siempre deberá pedir confirmación antes de realizar operaciones destructivas.

---

## 5. Gestión de archivos comprimidos

Una de las funcionalidades principales será poder descomprimir archivos directamente desde la interfaz de CRUX.

Cuando una descarga haya finalizado, CRUX deberá detectar automáticamente si el archivo es un formato comprimido o una imagen de disco compatible.

### 5.1. Formatos compatibles

Como mínimo:

- ZIP
- RAR
- 7Z
- TAR
- TAR.GZ
- TAR.BZ2
- TAR.XZ
- GZIP
- BZIP2
- XZ
- ISO

La detección se realizará mediante la extensión y, cuando sea posible, la identificación real del formato del archivo.

### 5.2. Funcionamiento

Ejemplo:

El usuario descarga:

```text
~/Downloads/archivo.zip
```

Una vez finalizada la descarga, selecciona el archivo en CRUX y pulsa Enter.

Aparecerá un menú contextual:

```text
┌──────────────────────────────────────────┐
│ ARCHIVE ACTIONS                           │
├──────────────────────────────────────────┤
│                                          │
│  > Extract here                          │
│    Extract to new folder                 │
│    Choose destination                    │
│    Open archive                          │
│    Cancel                                │
│                                          │
└──────────────────────────────────────────┘
```

Si selecciona `Extract here`, el contenido se extraerá en:

```text
~/Downloads/
```

Si selecciona `Extract to new folder`, se creará:

```text
~/Downloads/archivo/
```

También podrá seleccionar una ubicación diferente.

### 5.3. Comportamiento inteligente

- Detectar automáticamente los formatos compatibles.
- Mostrar el contenido del archivo antes de extraerlo.
- Permitir elegir los archivos que se desean extraer cuando el formato lo permita.
- Mostrar el progreso de extracción.
- Evitar sobrescribir archivos sin autorización.
- Detectar archivos comprimidos protegidos con contraseña y solicitarla.
- Detectar errores de integridad.
- Permitir cancelar una extracción.

**Seguridad:** CRUX deberá protegerse frente a rutas maliciosas dentro de archivos comprimidos (Zip Slip), enlaces simbólicos peligrosos y archivos que intenten extraerse fuera del destino seleccionado.

### 5.4. Archivos ISO

Los archivos ISO no se descomprimen exactamente igual que ZIP o RAR.

CRUX deberá ofrecer opciones específicas:

- Montar imagen ISO.
- Extraer su contenido.
- Abrir ubicación.
- Eliminar archivo.

En macOS se podrá integrar con las herramientas nativas del sistema.

---

## 6. Configuración de las descargas

### 6.1. Carpeta predeterminada

Por defecto, CRUX utilizará la carpeta Descargas del usuario.

En macOS:

```text
~/Downloads/
```

En otros sistemas operativos deberá detectar la carpeta correspondiente.

La ubicación se podrá cambiar desde la configuración de CRUX.

### 6.2. Configuración personalizada

El usuario podrá configurar:

- Carpeta de destino predeterminada.
- Carpeta específica para torrents.
- Número máximo de descargas simultáneas.
- Número máximo de conexiones por descarga.
- Límite global de velocidad.
- Límite individual de velocidad.
- Comportamiento al cerrar CRUX.
- Conservación del historial.
- Descompresión automática opcional.
- Notificaciones al completar descargas.

### 6.3. Destino individual

Al iniciar una descarga también podrá especificarse un destino:

```bash
crux https://example.com/file.zip -o ~/Documents/
```

Si no se especifica, se utilizará la carpeta predeterminada.

---

## 7. Gestión de torrents y enlaces magnet

CRUX deberá incluir soporte nativo mediante el motor de descargas seleccionado.

Se admitirán:

- Archivos .torrent.
- Enlaces magnet.
- Trackers.
- DHT.
- PEX.
- Descargas multiarchivo.
- Selección de archivos individuales cuando sea compatible.
- Pausa y reanudación.
- Control de subida y bajada.
- Gestión de peers.
- Verificación de piezas.

En el caso de torrents, la interfaz deberá mostrar información adicional:

```text
NAME: Linux Distribution
TYPE: BITTORRENT

DOWNLOADED: 4.2 GB / 8.0 GB
PROGRESS: 52%

DOWNLOAD SPEED: 12.5 MB/s
UPLOAD SPEED: 1.2 MB/s

PEERS: 24
SEEDS: 18
CONNECTIONS: 42

STATUS: DOWNLOADING
```

Las descargas torrent deberán poder gestionarse exactamente igual que las convencionales desde el panel principal.

---

## 8. Arquitectura y tecnologías

CRUX debe estar construido de forma modular, separando la interfaz, el motor de descargas y la lógica de negocio.

### 8.1. Tecnologías principales

| Tecnología | Responsabilidad |
|---|---|
| Node.js | Runtime principal |
| TypeScript | Lenguaje del proyecto |
| Ink / React | Interfaz interactiva de terminal |
| aria2 | Motor HTTP, HTTPS, FTP, SFTP y BitTorrent |
| SQLite | Historial y persistencia |
| Commander.js | Interpretación de comandos |
| Zod | Validación de configuración |
| execa | Ejecución segura de herramientas externas |

Para la interfaz se podrá utilizar Ink con React, permitiendo desarrollar componentes reutilizables para tablas, barras de progreso, menús y paneles.

### 8.2. Motor de descargas

aria2 será el motor principal.

CRUX se comunicará con aria2 mediante su API RPC.

No se debe implementar un segundo motor de HTTP o BitTorrent desde cero.

Se utilizarán adaptadores para integrar servicios que no sean compatibles directamente con aria2.

### 8.3. Integraciones adicionales

- MEGA: integración mediante cliente o API compatible.
- Extracción de archivos: 7-Zip, UnRAR y herramientas nativas cuando estén disponibles.
- ISO: herramientas específicas del sistema operativo.

Las dependencias externas deberán detectarse durante la instalación y mostrar instrucciones claras cuando falte alguna.

### 8.4. Persistencia

CRUX deberá guardar:

- Descargas activas.
- Descargas pausadas.
- Descargas completadas.
- Descargas fallidas.
- Rutas de destino.
- Historial de operaciones.
- Configuración del usuario.
- Identificadores de las tareas del motor.

La aplicación deberá recuperar su estado después de cerrar la terminal, reiniciar el programa o reiniciar el ordenador.

Los archivos parcialmente descargados deberán conservarse cuando sea posible para permitir la reanudación.

---

## 9. Funcionamiento en segundo plano

La gestión de descargas no debe depender de que la interfaz esté abierta.

Se recomienda implementar un proceso daemon independiente.

Esto permitirá:

- Cerrar la interfaz sin interrumpir las descargas.
- Abrir CRUX varias veces sin duplicar motores.
- Mantener las descargas después de cerrar la terminal.
- Consultar el estado desde diferentes sesiones.
- Recuperar automáticamente las tareas tras reiniciar el sistema cuando sea posible.

Ejemplo:

```bash
crux daemon start
crux daemon stop
crux daemon status
```

Al cerrar la interfaz mediante Q, las descargas continuarán ejecutándose en segundo plano.

El usuario deberá poder configurar si quiere que CRUX continúe descargando después de cerrar la aplicación.

---

## 10. Organización del proyecto

Estructura propuesta:

```text
crux/
│
├── src/
│   ├── cli/
│   │   ├── index.ts
│   │   └── commands/
│   │
│   ├── tui/
│   │   ├── App.tsx
│   │   ├── components/
│   │   ├── screens/
│   │   └── hooks/
│   │
│   ├── core/
│   │   ├── download-manager.ts
│   │   ├── queue-manager.ts
│   │   ├── task-manager.ts
│   │   └── event-manager.ts
│   │
│   ├── engines/
│   │   ├── aria2/
│   │   └── adapters/
│   │
│   ├── archive/
│   │   ├── detector.ts
│   │   ├── extractor.ts
│   │   └── iso-manager.ts
│   │
│   ├── storage/
│   │   ├── database.ts
│   │   └── repositories/
│   │
│   ├── daemon/
│   │
│   ├── config/
│   │
│   └── utils/
│
├── tests/
├── package.json
├── tsconfig.json
└── README.md
```

---

## 11. Comportamiento esperado y requisitos de calidad

CRUX deberá cumplir los siguientes principios:

1. **Ligereza:** consumo reducido de memoria y CPU cuando está inactivo.
2. **Velocidad:** aprovechar conexiones paralelas cuando el servidor lo permita.
3. **Persistencia:** ninguna descarga deberá perderse por cerrar accidentalmente la interfaz.
4. **Interactividad:** todas las operaciones habituales deben poder realizarse mediante teclado.
5. **Actualización en tiempo real:** progreso y velocidades actualizados sin bloquear la interfaz.
6. **Modularidad:** permitir añadir nuevos motores y servicios sin modificar el núcleo.
7. **Seguridad:** validar rutas, archivos, enlaces y operaciones destructivas.
8. **Portabilidad:** arquitectura preparada para macOS, Linux y Windows.
9. **Simplicidad:** el usuario no debe conocer el protocolo de descarga para utilizar CRUX.
10. **Fiabilidad:** gestionar errores, reintentos, desconexiones y descargas interrumpidas.

---

## 12. Fases de desarrollo

### Fase 1 — MVP

- Instalación y configuración inicial.
- Comando `crux URL`.
- Descargas HTTP y HTTPS.
- Integración con aria2.
- Interfaz TUI interactiva.
- Visualización de descargas en tiempo real.
- Pausar, reanudar y cancelar.
- Carpeta Descargas predeterminada.
- Historial persistente.
- Proceso en segundo plano.

### Fase 2 — Gestión avanzada

- BitTorrent y magnet.
- Gestión de peers.
- Descargas multiarchivo.
- Control de velocidad.
- Colas y prioridades.
- Reintentos automáticos.
- Selección de destino individual.

### Fase 3 — Gestión de archivos

- Detección automática de archivos comprimidos.
- Extracción ZIP, RAR, 7Z y TAR.
- Menú contextual de archivos completados.
- Extracción en la misma carpeta.
- Visualización del contenido de archivos comprimidos.
- Gestión de ISO.
- Prevención de sobrescrituras.

### Fase 4 — Integraciones

- MEGA.
- Servicios de almacenamiento en la nube.
- Integraciones multimedia compatibles.
- Más protocolos de descarga.

### Fase 5 — Pulido y distribución

- Optimización de rendimiento.
- Compatibilidad multiplataforma.
- Instalador y dependencias automáticas.
- Distribución mediante Homebrew.
- Documentación completa.
- Pruebas de recuperación y estabilidad.

---

## 13. Visión final

CRUX debe convertirse en un gestor universal de descargas que viva dentro de la terminal.

El usuario solo tendrá que escribir:

```bash
crux URL
```

Y CRUX se encargará del resto.

La terminal se transformará en un centro de gestión de descargas desde el que se podrán iniciar, visualizar, pausar, reanudar, cancelar, eliminar, organizar y descomprimir archivos sin salir de la aplicación.

La experiencia debe ser similar a utilizar un gestor gráfico moderno, pero manteniendo la ligereza, rapidez y eficiencia de las herramientas de terminal.

**CRUX — Everything you download, one terminal.**
