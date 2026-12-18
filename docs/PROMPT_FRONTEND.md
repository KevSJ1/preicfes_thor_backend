# Prompt para el desarrollador frontend — PreICFES Thor

> Pega este documento completo como contexto. El backend ya está implementado y probado; **no inventes endpoints**: usa solo los de aquí. La referencia completa está en `GET /api/documentacion` y en el README del backend.

## 0. Contexto técnico

- API REST, base `/api/v1`. Éxito: `{ "data": … }`. Error: `{ "error": { "code", "message", "details?" } }`.
- Auth: `Authorization: Bearer <accessToken>` (15 min). `POST /auth/refresh` rota el refresh token (guarda siempre el nuevo; reutilizar uno viejo cierra todas las sesiones).
- Roles: `ADMINISTRADOR`, `GESTOR_INSTITUCIONAL`, `PROFESOR`, `ESTUDIANTE`. Las rutas del colegio exigen la cabecera **`X-Institution-Id: <uuid>`** (el colegio activo del usuario, de `GET /users/me/institutions`). Sin ella el gestor recibe `403`.
- Un colegio deshabilitado responde `403 SCHOOL_DISABLED` en cualquier petición: muestra una pantalla "Tu colegio está deshabilitado" y cierra sesión.
- Idioma de la interfaz: español.

---

## 1. Colores personalizados + modo oscuro

**Alcance decidido:** las preferencias son **por usuario** (una sola paleta para todas sus interfaces), no por pantalla.

### Datos
`preferencias` ya viene en la respuesta de `login`, `refresh` (`data.user.preferencias`) y `GET /auth/me`:

```json
{ "tema": "SISTEMA", "colorPrincipal": null, "colorAcento": null }
```
- `tema`: `"CLARO" | "OSCURO" | "SISTEMA"` (SISTEMA = seguir `prefers-color-scheme`).
- `colorPrincipal`, `colorAcento`: `"#rrggbb"` en minúscula o `null` (usar el color de marca por defecto).

### Endpoints
- `GET /users/me/preferences` → preferencias actuales.
- `PATCH /users/me/preferences` con cualquier subconjunto de los 3 campos. Se **fusiona** con lo guardado; `null` restablece ese campo. Respuesta: preferencias completas. `400` si el color no es `#RRGGBB` o el tema es inválido.

### Qué construir
1. Sistema de **design tokens con variables CSS** (`--color-primary`, `--color-accent`, `--bg`, `--surface`, `--text`, `--border`, etc.) con dos conjuntos (claro/oscuro). Todo componente debe usar tokens, nunca colores fijos.
2. Aplicar el tema **antes del primer render** (evitar parpadeo): guarda una copia en `localStorage` y aplícala en un script inline; luego reconcilia con lo que devuelva el servidor al iniciar sesión.
3. Pantalla **"Apariencia"** en el perfil/configuración: selector Claro/Oscuro/Sistema, selector de color principal y de acento (paleta sugerida + `<input type="color">`), vista previa en vivo y botón "Restablecer" (envía `null`).
4. Derivar variantes (hover, fondo suave, texto sobre el color) desde el color elegido y **calcular el contraste** (WCAG AA ≥ 4.5:1) para decidir texto blanco/negro sobre el color principal; avisar si el color elegido es ilegible.
5. Guardar con **debounce** (~500 ms) al arrastrar el selector; aplicar de inmediato (optimista) y revertir si el `PATCH` falla.
6. Las gráficas (sección 5) deben leer los mismos tokens y verse bien en oscuro.

---

## 2. Inicio de sesión con Google

**El backend ya lo soporta**; falta la UI.

1. Al cargar la pantalla de login: `GET /auth/providers` → `{ contrasena: true, google: { habilitado, clientId } }`. Muestra el botón solo si `google.habilitado`.
2. Carga Google Identity Services (`https://accounts.google.com/gsi/client`) y usa `clientId` recibido (no lo dejes fijo en el código). El origen del frontend debe estar en "Orígenes autorizados" de Google Cloud (lo configura el backend/devops).
3. En el callback recibes un `credential` (ID token). Envíalo: `POST /auth/google` con `{ "idToken": "<credential>" }`.
4. Resultados:
   - `200` → `{ accessToken, refreshToken, user }`: sesión iniciada (igual que login).
   - `201` → cuenta **nueva**, queda `PENDIENTE`: muestra "Tu cuenta fue creada; un administrador debe activarla".
   - `403 ACCOUNT_NOT_ACTIVE` → "Tu cuenta aún no está activa".
   - `403 SCHOOL_DISABLED`, `401 INVALID_GOOGLE_TOKEN`, `409 GOOGLE_ACCOUNT_MISMATCH`, `503 GOOGLE_NOT_CONFIGURED` → mensajes claros.
5. Si el correo ya existía, la cuenta se **vincula** automáticamente (y se completa la foto si no tenía). No pidas contraseña. Un usuario solo-Google no tiene contraseña: en "Cambiar contraseña" ocultar o explicar (`vinculadoGoogle` viene en `GET /users/:id` solo para admin).
6. Botón responsive, ancho completo en móvil, también en la pantalla de registro.

---

## 3. Mejoras móviles + barra de navegación inferior

Diseño **mobile-first** (≥ 360 px de ancho), objetivos táctiles ≥ 44 px, respeta `safe-area-inset-bottom` (notch/gesture bar) y `100dvh`.

**Barra inferior (solo `< 768 px`; en escritorio se mantiene el menú lateral).** Máx. 5 destinos, icono + etiqueta, resalta la activa con el color principal del usuario (sección 1), oculta la barra mientras el estudiante está **dentro de un intento** (para no distraer ni tocar por accidente) y cuando el teclado está abierto.

| Rol | Pestañas sugeridas |
| --- | --- |
| Estudiante | Inicio · Simulacros · Mis aulas · Resultados · Perfil |
| Profesor | Inicio · Aulas · Asignaciones · Resultados · Perfil |
| Gestor institucional | Inicio · Estadísticas · Personas · Mi colegio · Perfil |
| Administrador | Inicio · Usuarios · Colegios · Contenido · Más |

Otros ajustes móviles: tablas → tarjetas apilables; filtros en *bottom sheet*; formularios con teclados correctos (`inputmode`, `autocomplete`); gráficas con scroll horizontal o versión compacta; el reloj/cronómetro del intento fijo arriba y legible; evita *hover* como único medio de interacción.

---

## 4. Página del colegio (interna y pública)

### 4.1 Configuración (solo `GESTOR_INSTITUCIONAL` del colegio, y admin)
Menú **Configuración → Página del colegio** (oculto para profesor/estudiante). Todas con `X-Institution-Id`.

- `GET /institutions/:id/page` → datos del colegio + configuración:
  ```json
  { "institucionId","nombre","nit","correo","telefono","direccion","ciudad","logoUrl","estado",
    "configurada": true, "slug": "colegio-san-jose", "slugSugerido": "…(solo si aún no configurada)",
    "publica": false, "eslogan","descripcion","mision","vision","sitioWeb",
    "redes": { "instagram": "https://…" }, "bannerUrl", "colorPrincipal",
    "mostrarContacto": true, "mostrarEstadisticas": true, "mostrarAreas": true,
    "rutaPublica": "/colegio/colegio-san-jose" , "fechaActualizacion" }
  ```
- `PATCH /institutions/:id/page` con **solo los campos que cambian**. Campos: `slug` (3–60, minúsculas/números/guiones), `publica` (bool), `eslogan` (160), `descripcion` (4000), `mision`/`vision` (2000), `sitioWeb`, `redes` (`facebook|instagram|x|youtube|tiktok|linkedin`, URLs http(s) o `null`; **enviar el objeto completo**), `bannerUrl`, `colorPrincipal` (`#RRGGBB`), `mostrarContacto`, `mostrarEstadisticas`, `mostrarAreas`, `logoUrl` (http(s) o `null` para quitar).
- Errores: `409 SLUG_TAKEN` (sugerir otro), `400 VALIDATION_ERROR` (`details.fieldErrors` por campo).
- **Datos institucionales** (nombre, NIT, correo, teléfono, dirección, ciudad): `PATCH /institutions/:id` (el gestor puede editarlos; solo el admin cambia `estado`).

**Subir logo/banner:** `POST /media/upload?nombreArchivo=logo.png&textoAlternativo=Logo` con el **archivo binario como cuerpo** y `Content-Type: image/png|jpeg|webp|gif` (máx. 5 MB; `415`/`413` si no cumple). Responde `{ data: { url, … } }`: envía esa `url` como `logoUrl`/`bannerUrl` en el `PATCH /page`. Incluye recorte/previsualización cuadrada para el logo.

**UX del formulario:** secciones (Identidad · Contenido · Contacto y redes · Visibilidad), vista previa en vivo de la página pública, interruptor grande **"Página pública"** (con aviso: "cualquier persona con el enlace podrá verla"), botón "Copiar enlace" (`<origen>/colegio/<slug>`), y un interruptor para cada bloque (contacto, estadísticas, áreas). Si `publica` es `false`, la URL pública devuelve 404.

### 4.2 Página interna del colegio
Para todos los miembros del colegio, una vista "Mi colegio" con logo, datos y la misma información (`GET /institutions/:id`, `GET /institutions/:id/page` solo está permitido al gestor → para los demás usa `GET /institutions/:id` y los datos públicos de `GET /public/colegios/:slug` si está publicada).

### 4.3 Página pública (sin login)
Ruta del frontend: **`/colegio/:slug`** (la SPA debe resolverla sin sesión; en nginx `try_files … /index.html`). Opcional: `/colegios` con el directorio.

- `GET /public/colegios?q=&limit=` → `[{ slug, nombre, ciudad, logoUrl, eslogan, colorPrincipal }]`.
- `GET /public/colegios/:slug` (404 si no existe, no es pública o el colegio no está activo → pantalla "Página no disponible"):
  ```json
  { "nombre","logoUrl","bannerUrl","eslogan","descripcion","mision","vision","sitioWeb","redes",
    "colorPrincipal","slug","publica","mostrarContacto","mostrarEstadisticas","mostrarAreas",
    "contacto": { "correo","telefono","direccion","ciudad" }  /* solo { ciudad } si mostrarContacto=false */,
    "estadisticas": null /* si mostrarEstadisticas=false */ | {
      "estudiantes": 120, "profesores": 8,
      "muestraSuficiente": true, "minimoEstudiantes": 5,
      "intentosFinalizados": 340, "estudiantesEvaluados": 98, "promedioPorcentaje": "61.40",
      "porMes": [{ "periodo": "2026-07-01", "intentos": 40, "promedioPorcentaje": "58.20" }],
      "areas": [{ "pruebaId","codigo","area":"Matemáticas","porcentajeAcierto":"55.10","estudiantes":90 }] } }
  ```
- Si `estadisticas.muestraSuficiente` es `false`, muestra solo número de estudiantes/profesores y un texto "Aún no hay suficientes datos para mostrar resultados" (por privacidad el backend no envía cifras).
- Tematiza la página con `colorPrincipal` **del colegio** (no con la preferencia del usuario), con soporte de modo oscuro. Incluye meta tags (`title`, `description`, Open Graph con logo) y diseño responsive. Las gráficas por área: barras horizontales (una por prueba ICFES), eje 0–100 %.
- Los valores numéricos decimales llegan como **string** (`"61.40"`): conviértelos con `Number()`.
- Cache: la respuesta trae `Cache-Control: public, max-age=60`.

---

## 5. Menú "Estadísticas y datos" del Gestor institucional

Entrada propia en el menú del gestor (en móvil: pestaña **Estadísticas**). Solo `GESTOR_INSTITUCIONAL` (con `X-Institution-Id`) y `ADMINISTRADOR`. Base: `GET /institutions/:id/analytics/<recurso>`.

**Filtros globales** (barra superior, se envían como query a todas las pestañas): `desde`, `hasta` (`AAAA-MM-DD`), `modalidad` (`RAPIDO` = cuestionarios rápidos · `REAL` = simulacros), `origen` (`ASIGNADO` = exámenes/pruebas asignados a un aula · `LIBRE` = práctica libre del estudiante), `aulaId`. Presets: 7 días, 30 días, este periodo, todo. Mantén los filtros en la URL.

**Definiciones que debes mostrar en un tooltip de ayuda:** "Área" = prueba ICFES (Matemáticas, Lectura Crítica, Sociales y Ciudadanas, Ciencias Naturales, Inglés). "Porcentaje" = respuestas correctas ÷ total de preguntas del cuestionario; **no es un puntaje oficial del ICFES**. Solo cuentan intentos **finalizados** de estudiantes con vinculación activa al colegio.

| Pestaña | Endpoint | Qué mostrar |
| --- | --- | --- |
| **Resumen** | `GET …/analytics/resumen` | Tarjetas KPI y desglose (ver abajo). |
| **Áreas** | `GET …/analytics/areas` → `[{pruebaId,codigo,area,preguntasEvaluadas,aciertos,porcentajeAcierto,estudiantes,intentos}]` | Barras por área; al tocar una, **drill-down** con `GET …/analytics/competencias?pruebaId=<uuid>` → `[{competenciaId,codigo,nombre,preguntasEvaluadas,aciertos,porcentajeAcierto,estudiantes}]`. Resalta el área más débil. |
| **Modalidades** | `GET …/analytics/modalidades` → `[{modalidad,origen,intentos,estudiantes,cuestionarios,promedioPorcentaje,ultimoIntento}]` | Comparativa Simulacros (REAL) vs Rápidos (RAPIDO), y Asignados (exámenes/pruebas) vs Libres. |
| **Cuestionarios** | `GET …/analytics/cuestionarios?limit=&offset=` → `[{id,nombre,modalidad,ambito("GLOBAL"/"PROPIO"),estado,intentos,estudiantes,promedioPorcentaje,minimoPorcentaje,maximoPorcentaje,intentosAsignados,ultimoIntento}]` | Tabla ordenable por uso/promedio. |
| **Aulas y profesores** | `GET …/analytics/aulas` → `[{id,nombre,estado,profesorId,profesor,matriculados,asignaciones,intentos,estudiantesEvaluados,promedioPorcentaje,ultimoIntento}]` | Ranking de aulas; participación = `estudiantesEvaluados / matriculados`. |
| **Asignaciones** | `GET …/analytics/asignaciones?limit=&offset=` → `[{id,estado,fechaApertura,fechaCierre,aulaId,aula,profesor,cuestionarioId,cuestionario,modalidad,matriculados,presentaron,intentos,promedioPorcentaje}]` | Tasa de cumplimiento = `presentaron / matriculados` con barra de progreso. |
| **Tendencia** | `GET …/analytics/tendencia?granularidad=mes\|semana` → `[{periodo,intentos,estudiantes,promedioPorcentaje,rapidos,simulacros,asignados,libres}]` | Línea de promedio + barras de intentos. |
| **Estudiantes** | `GET …/analytics/estudiantes?orden=promedio\|intentos\|ultimo\|nombre&dir=asc\|desc&sinActividad=true&limit=&offset=` → `[{id,nombres,apellidos,correo,intentos,promedioPorcentaje,ultimoIntento}]` | Tabla/lista con búsqueda local; filtro "Sin actividad" para detectar quién no ha presentado nada. **Datos personales: solo gestor/admin.** |

**Resumen** — `data`:
```json
{ "institucion": {"id","nombre"}, "filtros": {…},
  "personas": {"estudiantes","profesores","gestores"},
  "aulas": {"activas","archivadas","inactivas"},
  "asignaciones": {"PROGRAMADA":0,"ABIERTA":2,"CERRADA":5,"CANCELADA":0},
  "cuestionarios": {"propiosPublicados","propiosBorrador","propiosArchivados","globalesHabilitados"},
  "intentos": {"porEstado": {"FINALIZADO":340,"EN_PROGRESO":3,"VENCIDO":9}, "finalizados":340},
  "rendimiento": {"promedioPorcentaje":"61.40","estudiantesEvaluados":98,"participacionPorcentaje":81.67,"ultimoIntento":"…"} }
```
(Claves de `asignaciones`/`porEstado` solo aparecen si hay datos: usa `?? 0`.)

**Reglas de UI:** estados vacíos con explicación y llamada a la acción ("Aún no hay intentos en este rango"), *skeletons* de carga, errores `400` por filtros inválidos mostrados junto al filtro, exportar a CSV lo que se ve en tablas (cliente), y gráficas accesibles (etiquetas/valores visibles, no solo color; paleta compatible con modo oscuro). En móvil: KPIs en carrusel o grid 2×N, pestañas con scroll horizontal, tablas como tarjetas.

---

## 6. Criterios de aceptación

- [ ] Cambiar tema/colores persiste tras cerrar sesión y en otro dispositivo; sin parpadeo al cargar.
- [ ] Botón de Google visible solo si `/auth/providers` lo habilita; maneja 200/201/403 correctamente.
- [ ] En móvil hay barra inferior por rol, que se oculta durante un intento y respeta safe-area.
- [ ] El gestor edita logo/datos/visibilidad y la URL `/colegio/<slug>` funciona sin sesión solo si `publica` es true.
- [ ] Profesor/estudiante no ven la configuración de página ni las estadísticas del colegio (el backend devuelve 403).
- [ ] Cada pestaña de estadísticas respeta los filtros y maneja vacío/carga/error.
- [ ] Nada de datos nominales de estudiantes en la página pública.
