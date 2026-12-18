/*
 * Prueba de extremo a extremo contra una base PostgreSQL real con SQL/preicfes.sql y SQL/seed.sql cargados.
 * Escribe datos: úsala solo con una base desechable, indicada en TEST_DATABASE_URL.
 *   TEST_DATABASE_URL=postgresql://... npm test
 */
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

const databaseUrl = process.env.TEST_DATABASE_URL;
const skip = databaseUrl ? false : 'Define TEST_DATABASE_URL con una base desechable';

let server;
let baseUrl;
let pool;
const run = randomUUID().slice(0, 8);
const password = 'Clave-segura-123';

async function api(method, path, { token, body, institution, raw } = {}) {
  const headers = {};
  if (token) headers.authorization = `Bearer ${token}`;
  if (institution) headers['x-institution-id'] = institution;
  if (body !== undefined) headers['content-type'] = 'application/json';
  const response = await fetch(`${baseUrl}${path}`, { method, headers, body: raw ?? (body === undefined ? undefined : JSON.stringify(body)) });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
}

const expectStatus = (response, status) => assert.equal(response.status, status, JSON.stringify(response.body));

describe('PreICFES Thor API', { skip }, () => {
  const state = {};

  before(async () => {
    process.env.NODE_ENV = 'test';
    process.env.DATABASE_URL = databaseUrl;
    process.env.PUBLIC_MIN_SAMPLE = '1';
    const { app } = await import('../src/app.js');
    ({ pool } = await import('../src/db/pool.js'));
    const argon2 = (await import('argon2')).default;
    await new Promise((resolve) => { server = app.listen(0, resolve); });
    baseUrl = `http://127.0.0.1:${server.address().port}`;

    // Bootstrap del administrador directamente en la base, como en scripts/create-admin.js.
    state.adminEmail = `admin-${run}@test.local`;
    await pool.query(
      `INSERT INTO usuario (id_usuario, id_rol, nombres, apellidos, correo, contrasena_hash, estado, fecha_actualizacion)
       SELECT $1, id_rol, 'Admin', 'Prueba', $2, $3, 'ACTIVO', CURRENT_TIMESTAMP FROM rol WHERE codigo = 'ADMINISTRADOR'`,
      [randomUUID(), state.adminEmail, await argon2.hash(password)],
    );
  });

  after(async () => {
    await new Promise((resolve) => server?.close(resolve));
    await pool?.end();
  });

  const login = async (correo) => {
    const response = await api('POST', '/api/v1/auth/login', { body: { correo, contrasena: password } });
    expectStatus(response, 200);
    return response.body.data;
  };

  test('salud y errores genéricos', async () => {
    expectStatus(await api('GET', '/health'), 200);
    const badJson = await api('POST', '/api/v1/auth/login', { raw: '{"correo":', body: null });
    expectStatus(badJson, 400);
    assert.equal(badJson.body.error.code, 'INVALID_JSON');
    expectStatus(await api('GET', '/api/v1/no-existe'), 404);
  });

  test('registro, activación y roles', async () => {
    const admin = await login(state.adminEmail);
    state.admin = admin.accessToken;
    state.adminRefresh = admin.refreshToken;

    const request = await api('POST', '/api/v1/institution-requests', {
      body: { nombreInstitucion: `Colegio ${run}`, nombreResponsable: 'Rectora', cargo: 'Rectora', correoInstitucional: `rectoria-${run}@test.local`, telefono: '3000000000', ciudad: 'Montería', rangoEstudiantes: '100-500', aceptaPoliticaDatos: true },
    });
    expectStatus(request, 201);
    const approved = await api('PATCH', `/api/v1/institution-requests/${request.body.data.id}/review`, { token: state.admin, body: { estado: 'APROBADA' } });
    expectStatus(approved, 200);
    state.institution = approved.body.data.institucionId;
    expectStatus(await api('PATCH', `/api/v1/institution-requests/${request.body.data.id}/review`, { token: state.admin, body: { estado: 'RECHAZADA' } }), 409);


    for (const [key, rol] of [['teacher', 'PROFESOR'], ['manager', 'GESTOR_INSTITUCIONAL'], ['student', 'ESTUDIANTE']]) {
      const correo = `${key}-${run}@test.local`;
      const registered = await api('POST', '/api/v1/auth/register', { body: { nombres: key, apellidos: 'Prueba', correo, contrasena: password } });
      expectStatus(registered, 201);
      expectStatus(await api('POST', '/api/v1/auth/login', { body: { correo, contrasena: password } }), 401);
      // Todo registro queda en COLEGIO POR ASIGNAR y no se activa hasta tener un colegio real.
      const pending = await api('GET', `/api/v1/users/${registered.body.data.id}`, { token: state.admin });
      assert.deepEqual(pending.body.data.colegios.map((colegio) => colegio.porAsignar), [true]);
      assert.equal(pending.body.data.colegios[0].nombre, 'COLEGIO POR ASIGNAR');
      const noSchool = await api('PATCH', `/api/v1/users/${registered.body.data.id}`, { token: state.admin, body: { estado: 'ACTIVO', rol } });
      expectStatus(noSchool, 409);
      assert.equal(noSchool.body.error.code, 'SCHOOL_REQUIRED');
      expectStatus(await api('PATCH', `/api/v1/users/${registered.body.data.id}`, { token: state.admin, body: { estado: 'ACTIVO', rol, institucionId: '00000000-0000-4000-8000-000000000001' } }), 400);
      const assigned = await api('PATCH', `/api/v1/users/${registered.body.data.id}`, { token: state.admin, body: { estado: 'ACTIVO', rol, institucionId: state.institution } });
      expectStatus(assigned, 200);
      assert.deepEqual(assigned.body.data.colegios.map((colegio) => [colegio.id, colegio.rol]), [[state.institution, rol]]);
      state[`${key}Id`] = registered.body.data.id;
      state[`${key}Email`] = correo;
      state[key] = (await login(correo)).accessToken;
    }
    const duplicate = await api('POST', '/api/v1/auth/register', { body: { nombres: 'x', apellidos: 'y', correo: state.studentEmail.toUpperCase(), contrasena: password } });
    expectStatus(duplicate, 409);
    const extra = await api('POST', '/api/v1/auth/register', { body: { nombres: 'x', apellidos: 'y', correo: `x-${run}@t.local`, contrasena: password, rol: 'ADMINISTRADOR' } });
    expectStatus(extra, 400);
    expectStatus(await api('PATCH', `/api/v1/users/${state.studentId}`, { token: state.student, body: { estado: 'ACTIVO' } }), 403);
    expectStatus(await api('GET', '/api/v1/users/no-es-uuid', { token: state.admin }), 400);
  });

  test('foto de perfil y proveedores de inicio de sesión', async () => {
    const before = await login(state.studentEmail);
    assert.equal(before.user.fotoPerfilUrl, null);
    const foto = 'https://cdn.example.com/perfil.png';
    const updated = await api('PATCH', '/api/v1/users/me', { token: state.student, body: { fotoPerfilUrl: foto } });
    expectStatus(updated, 200);
    assert.equal(updated.body.data.fotoPerfilUrl, foto);
    expectStatus(await api('PATCH', '/api/v1/users/me', { token: state.student, body: { fotoPerfilUrl: 'ftp://x.com/a.png' } }), 400);
    expectStatus(await api('PATCH', '/api/v1/users/me', { token: state.student, body: { rol: 'ADMINISTRADOR' } }), 400);
    assert.equal((await api('GET', '/api/v1/auth/me', { token: state.student })).body.data.fotoPerfilUrl, foto);
    assert.equal((await login(state.studentEmail)).user.fotoPerfilUrl, foto);

    const providers = await api('GET', '/api/v1/auth/providers');
    expectStatus(providers, 200);
    const google = await api('POST', '/api/v1/auth/google', { body: { idToken: 'no-es-un-token' } });
    if (providers.body.data.google.habilitado) {
      expectStatus(google, 401);
      assert.equal(google.body.error.code, 'INVALID_GOOGLE_TOKEN');
    } else {
      expectStatus(google, 503);
      assert.equal(google.body.error.code, 'GOOGLE_NOT_CONFIGURED');
    }

    // Una cuenta creada con Google no tiene contraseña: no entra por /auth/login.
    const googleEmail = `google-${run}@test.local`;
    await pool.query(
      `INSERT INTO usuario (id_usuario, id_rol, nombres, apellidos, correo, google_sub, estado, fecha_actualizacion)
       SELECT $1, id_rol, 'Google', 'Prueba', $2, $3, 'ACTIVO', CURRENT_TIMESTAMP FROM rol WHERE codigo = 'ESTUDIANTE'`,
      [randomUUID(), googleEmail, `sub-${run}`],
    );
    expectStatus(await api('POST', '/api/v1/auth/login', { body: { correo: googleEmail, contrasena: password } }), 401);
  });

  test('rotación de refresh token y detección de reutilización', async () => {
    const first = await login(state.studentEmail);
    const rotated = await api('POST', '/api/v1/auth/refresh', { body: { refreshToken: first.refreshToken } });
    expectStatus(rotated, 200);
    // Reutilizar el token viejo revoca todas las sesiones, incluida la nueva.
    expectStatus(await api('POST', '/api/v1/auth/refresh', { body: { refreshToken: first.refreshToken } }), 401);
    expectStatus(await api('POST', '/api/v1/auth/refresh', { body: { refreshToken: rotated.body.data.refreshToken } }), 401);
  });

  test('institución, miembros y solicitud pública', async () => {
    expectStatus(await api('POST', `/api/v1/institutions/${state.institution}/members`, { token: state.admin, body: { correo: state.managerEmail, rol: 'GESTOR_INSTITUCIONAL' } }), 201);
    // El gestor vincula al profesor usando X-Institution-Id.
    const mismatch = await api('POST', `/api/v1/institutions/${state.institution}/members`, { token: state.manager, institution: state.institution, body: { correo: state.studentEmail, rol: 'PROFESOR' } });
    expectStatus(mismatch, 400);
    assert.equal(mismatch.body.error.code, 'ROLE_MISMATCH');
    expectStatus(await api('POST', `/api/v1/institutions/${state.institution}/members`, { token: state.manager, institution: state.institution, body: { correo: state.teacherEmail, rol: 'PROFESOR' } }), 201);
    expectStatus(await api('POST', `/api/v1/institutions/${state.institution}/members`, { token: state.manager, body: { correo: state.teacherEmail, rol: 'PROFESOR' } }), 403);
    const members = await api('GET', `/api/v1/institutions/${state.institution}/members`, { token: state.manager, institution: state.institution });
    expectStatus(members, 200);
    assert.equal(members.body.data.length, 3);
  });

  test('catálogos administrables', async () => {
    const catalogs = await api('GET', '/api/v1/catalogs');
    expectStatus(catalogs, 200);
    const math = catalogs.body.data.pruebas.find((prueba) => prueba.codigo === 'MATEMATICAS');
    state.math = math.id;
    state.tipo = catalogs.body.data.tiposPregunta[0].id;
    state.dificultad = catalogs.body.data.dificultades[0].id;
    state.modalidad = catalogs.body.data.modalidades.find((modalidad) => modalidad.codigo === 'RAPIDO').id;

    expectStatus(await api('POST', `/api/v1/catalogs/pruebas/${math.id}/competencias`, { token: state.teacher, body: { codigo: 'X', nombre: 'X' } }), 403);
    const competencia = await api('POST', `/api/v1/catalogs/pruebas/${math.id}/competencias`, { token: state.admin, body: { codigo: `C-${run}`, nombre: 'Razonamiento' } });
    expectStatus(competencia, 201);
    const afirmacion = await api('POST', `/api/v1/catalogs/competencias/${competencia.body.data.id}/afirmaciones`, { token: state.admin, body: { codigo: 'A1', descripcion: 'Afirmación' } });
    const evidencia = await api('POST', `/api/v1/catalogs/afirmaciones/${afirmacion.body.data.id}/evidencias`, { token: state.admin, body: { codigo: 'E1', descripcion: 'Evidencia' } });
    const tarea = await api('POST', `/api/v1/catalogs/evidencias/${evidencia.body.data.id}/tareas`, { token: state.admin, body: { codigo: 'T1', descripcion: 'Tarea' } });
    expectStatus(tarea, 201);
    state.tarea = tarea.body.data.id;
    const componente = await api('POST', `/api/v1/catalogs/pruebas/${math.id}/componentes`, { token: state.admin, body: { nombre: `Álgebra ${run}` } });
    const tema = await api('POST', `/api/v1/catalogs/componentes/${componente.body.data.id}/temas`, { token: state.admin, body: { nombre: 'Ecuaciones' } });
    expectStatus(tema, 201);
    state.tema = tema.body.data.id;
    const temas = await api('GET', `/api/v1/catalogs/componentes/${componente.body.data.id}/temas`);
    assert.equal(temas.body.data.length, 1);
  });

  test('contenido: recursos, estímulos, preguntas e importación', async () => {
    const media = await api('POST', '/api/v1/media', { token: state.teacher, body: { tipo: 'IMAGEN', url: 'https://cdn.example.com/grafica.png', nombreArchivo: 'grafica.png', mimeType: 'image/png' } });
    expectStatus(media, 201);
    expectStatus(await api('POST', '/api/v1/media', { token: state.teacher, body: { tipo: 'IMAGEN', url: 'https://x.com/a.pdf', nombreArchivo: 'a.pdf', mimeType: 'application/pdf' } }), 400);

    const stimulus = await api('POST', '/api/v1/stimuli', { token: state.teacher, body: { titulo: 'Texto base', contenido: 'Un tren sale a las 8...', recursos: [media.body.data.id] } });
    expectStatus(stimulus, 201);
    const question = (enunciado) => ({
      tipoPreguntaId: state.tipo, dificultadId: state.dificultad, tareaId: state.tarea, estimuloVersionId: stimulus.body.data.id,
      enunciado, explicacion: 'Porque sí', opciones: [{ letra: 'A', contenido: '2', orden: 1 }, { letra: 'B', contenido: '3', orden: 2 }],
      respuestaCorrecta: 'A', temas: [state.tema], recursos: [media.body.data.id],
    });
    const q1 = await api('POST', '/api/v1/questions', { token: state.teacher, body: question('¿1+1?') });
    expectStatus(q1, 201);
    // No se publica con el estímulo en borrador.
    expectStatus(await api('POST', `/api/v1/questions/${q1.body.data.versionId}/publish`, { token: state.teacher }), 400);
    expectStatus(await api('POST', `/api/v1/stimuli/${stimulus.body.data.id}/publish`, { token: state.teacher }), 200);
    expectStatus(await api('POST', `/api/v1/questions/${q1.body.data.versionId}/publish`, { token: state.teacher }), 200);
    expectStatus(await api('POST', '/api/v1/questions', { token: state.teacher, body: { ...question('x'), respuestaCorrecta: 'Z' } }), 400);

    const imported = await api('POST', '/api/v1/questions/import', {
      token: state.teacher,
      body: { nombreArchivo: 'banco.json', preguntas: [question('¿2+0?'), { enunciado: 'incompleta' }, { ...question('¿mala ref?'), temas: [randomUUID()] }] },
    });
    expectStatus(imported, 201);
    assert.equal(imported.body.data.estado, 'COMPLETADA_CON_ERRORES');
    assert.equal(imported.body.data.filasExitosas, 1);
    assert.equal(imported.body.data.filasFallidas, 2);
    const batch = await api('GET', `/api/v1/questions/imports/${imported.body.data.id}`, { token: state.teacher });
    assert.ok(batch.body.data.errores.some((error) => error.fila === 3 && error.codigo === 'INVALID_REFERENCE'));
    const q2 = imported.body.data.preguntas[0].versionId;
    expectStatus(await api('POST', `/api/v1/questions/${q2}/publish`, { token: state.teacher }), 200);

    // Nueva versión publicada archiva la anterior.
    const v2 = await api('POST', `/api/v1/questions/${q1.body.data.preguntaId}/versions`, { token: state.teacher, body: question('¿1+1? (v2)') });
    expectStatus(await api('POST', `/api/v1/questions/${v2.body.data.versionId}/publish`, { token: state.teacher }), 200);
    const old = await api('GET', `/api/v1/questions/${q1.body.data.versionId}`, { token: state.teacher });
    assert.equal(old.body.data.estado, 'ARCHIVADA');
    const detail = await api('GET', `/api/v1/questions/${v2.body.data.versionId}`, { token: state.teacher });
    assert.equal(detail.body.data.clave.letra, 'A');
    assert.equal(detail.body.data.recursos.length, 1);
    state.questions = [v2.body.data.versionId, q2];
  });

  test('plantilla y cuestionario', async () => {
    const template = await api('POST', '/api/v1/templates', { token: state.teacher, body: { modalidadId: state.modalidad, nombre: `Rápido ${run}`, sesiones: [{ pruebaId: state.math, numeroSesion: 1, cantidadPreguntas: 2, duracionMinutos: 30, orden: 1 }] } });
    expectStatus(template, 201);
    const questionnaire = await api('POST', '/api/v1/questionnaires', { token: state.teacher, body: { plantillaId: template.body.data.id, nombre: `Simulacro ${run}` } });
    expectStatus(questionnaire, 201);
    const id = questionnaire.body.data.id;
    expectStatus(await api('POST', `/api/v1/questionnaires/${id}/publish`, { token: state.teacher }), 400);
    const session = await api('POST', `/api/v1/questionnaires/${id}/sessions`, { token: state.teacher, body: { numeroSesion: 1, nombre: 'Sesión 1', duracionMinutos: 30, orden: 1 } });
    for (const [index, versionPreguntaId] of state.questions.entries()) {
      expectStatus(await api('POST', `/api/v1/questionnaires/${id}/sessions/${session.body.data.id}/items`, { token: state.teacher, body: { versionPreguntaId, orden: index + 1 } }), 201);
    }
    expectStatus(await api('POST', `/api/v1/questionnaires/${id}/publish`, { token: state.teacher }), 200);
    expectStatus(await api('POST', `/api/v1/questionnaires/${id}/sessions`, { token: state.teacher, body: { numeroSesion: 2, nombre: 'x', duracionMinutos: 1, orden: 2 } }), 409);
    state.questionnaire = id;
  });

  test('aula, invitación, matrícula y asignación', async () => {
    expectStatus(await api('POST', '/api/v1/classrooms', { token: state.teacher, body: { nombre: '11A' } }), 400);
    const classroom = await api('POST', '/api/v1/classrooms', { token: state.teacher, institution: state.institution, body: { nombre: '11A' } });
    expectStatus(classroom, 201);
    state.classroom = classroom.body.data.id;
    const invitation = await api('POST', `/api/v1/classrooms/${state.classroom}/invitations`, { token: state.teacher, body: { usosMaximos: 30 } });
    expectStatus(invitation, 201);
    expectStatus(await api('POST', '/api/v1/classrooms/enroll', { token: state.student, body: { codigo: invitation.body.data.codigo.toLowerCase() } }), 201);
    expectStatus(await api('POST', '/api/v1/classrooms/enroll', { token: state.student, body: { codigo: invitation.body.data.codigo } }), 409);

    const window = { fechaApertura: new Date(Date.now() - 60000).toISOString(), fechaCierre: new Date(Date.now() + 86400000).toISOString() };
    // Solo el profesor del aula puede asignar.
    expectStatus(await api('POST', `/api/v1/classrooms/${state.classroom}/assignments`, { token: state.admin, body: { cuestionarioId: state.questionnaire, ...window } }), 403);
    const assignment = await api('POST', `/api/v1/classrooms/${state.classroom}/assignments`, { token: state.teacher, body: { cuestionarioId: state.questionnaire, intentosPermitidos: 2, ...window } });
    expectStatus(assignment, 201);
    state.assignment = assignment.body.data.id;

    const mine = await api('GET', '/api/v1/classrooms/mine', { token: state.student });
    expectStatus(mine, 200);
    assert.equal(mine.body.data[0].asignaciones[0].estado, 'ABIERTA');
  });

  test('intento del estudiante, calificación y revisión docente', async () => {
    const started = await api('POST', `/api/v1/attempts/assignments/${state.assignment}`, { token: state.student });
    expectStatus(started, 201);
    const attemptId = started.body.data.id;
    const again = await api('POST', `/api/v1/attempts/assignments/${state.assignment}`, { token: state.student });
    expectStatus(again, 409);
    assert.equal(again.body.error.details.intentoId, attemptId);

    const attempt = await api('GET', `/api/v1/attempts/${attemptId}`, { token: state.student });
    expectStatus(attempt, 200);
    assert.ok(attempt.body.data.fechaLimite);
    const items = attempt.body.data.sesiones[0].items;
    assert.equal(items[0].estimulo.contenido, 'Un tren sale a las 8...');
    assert.ok(!JSON.stringify(attempt.body.data).includes('clave'), 'el estudiante no debe recibir claves');

    const optionA = (item) => item.opciones.find((option) => option.letra === 'A').id;
    const optionB = (item) => item.opciones.find((option) => option.letra === 'B').id;
    expectStatus(await api('PUT', `/api/v1/attempts/${attemptId}/answers/${items[0].id}`, { token: state.student, body: { opcionId: optionA(items[0]) } }), 200);
    expectStatus(await api('PUT', `/api/v1/attempts/${attemptId}/answers/${items[1].id}`, { token: state.student, body: { opcionId: optionB(items[1]) } }), 200);
    const foreign = await api('PUT', `/api/v1/attempts/${attemptId}/answers/${items[1].id}`, { token: state.student, body: { opcionId: optionA(items[0]) } });
    expectStatus(foreign, 400);

    const finished = await api('POST', `/api/v1/attempts/${attemptId}/finish`, { token: state.student });
    expectStatus(finished, 200);
    assert.equal(finished.body.data.estado, 'FINALIZADO');
    assert.equal(Number(finished.body.data.resultado.porcentaje), 50);

    const review = await api('GET', `/api/v1/attempts/${attemptId}/review`, { token: state.teacher });
    expectStatus(review, 200);
    assert.deepEqual(review.body.data.sesiones[0].items.map((item) => item.correcta), [true, false]);
    expectStatus(await api('GET', `/api/v1/attempts/${attemptId}/review`, { token: state.student }), 403);

    const results = await api('GET', `/api/v1/classrooms/${state.classroom}/results`, { token: state.teacher });
    assert.equal(results.body.data.length, 1);
    const progress = await api('GET', `/api/v1/institutions/${state.institution}/progress`, { token: state.manager, institution: state.institution });
    assert.equal(Number(progress.body.data[0].promedioPorcentaje), 50);
  });

  test('cerrar la asignación vence el intento en curso (y el cambio persiste)', async () => {
    const started = await api('POST', `/api/v1/attempts/assignments/${state.assignment}`, { token: state.student });
    expectStatus(started, 201);
    const attemptId = started.body.data.id;
    const attempt = await api('GET', `/api/v1/attempts/${attemptId}`, { token: state.student });
    const item = attempt.body.data.sesiones[0].items[0];
    expectStatus(await api('PATCH', `/api/v1/classrooms/${state.classroom}/assignments/${state.assignment}`, { token: state.teacher, body: { estado: 'CERRADA' } }), 200);
    const answer = await api('PUT', `/api/v1/attempts/${attemptId}/answers/${item.id}`, { token: state.student, body: { opcionId: item.opciones[0].id } });
    expectStatus(answer, 403);
    assert.equal(answer.body.error.code, 'ATTEMPT_EXPIRED');
    const after = await api('GET', `/api/v1/attempts/${attemptId}/result`, { token: state.student });
    assert.equal(after.body.data.estado, 'VENCIDO');
  });

  test('preferencias de interfaz: modo oscuro y colores', async () => {
    const initial = await api('GET', '/api/v1/auth/me', { token: state.student });
    assert.deepEqual(initial.body.data.preferencias, { tema: 'SISTEMA', colorPrincipal: null, colorAcento: null });
    const saved = await api('PATCH', '/api/v1/users/me/preferences', { token: state.student, body: { tema: 'OSCURO', colorPrincipal: '#1E88E5' } });
    expectStatus(saved, 200);
    assert.deepEqual(saved.body.data, { tema: 'OSCURO', colorPrincipal: '#1e88e5', colorAcento: null });
    const merged = await api('PATCH', '/api/v1/users/me/preferences', { token: state.student, body: { colorAcento: '#ff9800' } });
    assert.deepEqual(merged.body.data, { tema: 'OSCURO', colorPrincipal: '#1e88e5', colorAcento: '#ff9800' });
    // Persisten entre sesiones y llegan en el login.
    assert.deepEqual((await login(state.studentEmail)).user.preferencias, merged.body.data);
    const reset = await api('PATCH', '/api/v1/users/me/preferences', { token: state.student, body: { tema: null, colorPrincipal: null } });
    assert.deepEqual(reset.body.data, { tema: 'SISTEMA', colorPrincipal: null, colorAcento: '#ff9800' });
    for (const body of [{ tema: 'NEGRO' }, { colorPrincipal: 'rojo' }, { colorPrincipal: 'javascript:1' }, {}, { otro: 1 }]) {
      expectStatus(await api('PATCH', '/api/v1/users/me/preferences', { token: state.student, body }), 400);
    }
    // Las preferencias de un usuario no afectan a otro.
    assert.equal((await api('GET', '/api/v1/users/me/preferences', { token: state.teacher })).body.data.tema, 'SISTEMA');
    expectStatus(await api('GET', '/api/v1/users/me/preferences'), 401);
  });

  test('página del colegio: configuración del gestor y página pública', async () => {
    const page = `/api/v1/institutions/${state.institution}/page`;
    const asManager = (method, path, body) => api(method, path, { token: state.manager, institution: state.institution, body });
    const initial = await asManager('GET', page);
    expectStatus(initial, 200);
    assert.equal(initial.body.data.configurada, false);
    assert.ok(initial.body.data.slugSugerido);
    // Solo el gestor de ese colegio (y el administrador) la ven o editan.
    expectStatus(await api('GET', page, { token: state.teacher, institution: state.institution }), 403);
    expectStatus(await api('GET', page, { token: state.student }), 403);
    expectStatus(await api('PATCH', page, { token: state.manager, body: { publica: true } }), 403);

    const slug = `colegio-${run}`;
    expectStatus(await asManager('PATCH', page, { slug: 'Mal Slug' }), 400);
    expectStatus(await asManager('PATCH', page, { logoUrl: 'javascript:alert(1)' }), 400);
    expectStatus(await asManager('PATCH', page, { redes: { myspace: 'https://x.test' } }), 400);
    const created = await asManager('PATCH', page, {
      slug, publica: false, eslogan: 'Aprender es volar', descripcion: 'Colegio de prueba', logoUrl: 'https://cdn.example.com/logo.png',
      redes: { instagram: 'https://instagram.com/colegio', facebook: null }, colorPrincipal: '#0D47A1', sitioWeb: 'https://colegio.example.com',
    });
    expectStatus(created, 200);
    assert.equal(created.body.data.configurada, true);
    assert.equal(created.body.data.logoUrl, 'https://cdn.example.com/logo.png');
    assert.deepEqual(created.body.data.redes, { instagram: 'https://instagram.com/colegio' });
    assert.equal(created.body.data.colorPrincipal, '#0d47a1');

    // Mientras no sea pública, responde 404 aunque exista.
    expectStatus(await api('GET', `/api/v1/public/colegios/${slug}`), 404);
    const published = await asManager('PATCH', page, { publica: true });
    assert.equal(published.body.data.rutaPublica, `/colegio/${slug}`);

    const publicPage = await api('GET', `/api/v1/public/colegios/${slug}`);
    expectStatus(publicPage, 200);
    const view = publicPage.body.data;
    assert.equal(view.eslogan, 'Aprender es volar');
    assert.equal(view.logoUrl, 'https://cdn.example.com/logo.png');
    assert.equal(view.id, undefined);
    assert.equal(view.estadisticas.muestraSuficiente, true);
    assert.equal(Number(view.estadisticas.promedioPorcentaje), 50);
    assert.ok(view.estadisticas.areas.every((area) => area.area && !('estudianteId' in area)));
    assert.ok(!JSON.stringify(view).includes(state.studentEmail), 'la página pública no expone personas');

    // Ocultar contacto y estadísticas.
    await asManager('PATCH', page, { mostrarContacto: false, mostrarEstadisticas: false });
    const hidden = (await api('GET', `/api/v1/public/colegios/${slug}`)).body.data;
    assert.equal(hidden.estadisticas, null);
    assert.deepEqual(Object.keys(hidden.contacto), ['ciudad']);
    const listed = await api('GET', '/api/v1/public/colegios');
    assert.ok(listed.body.data.some((school) => school.slug === slug));

    // Slug único entre colegios y colegio deshabilitado => 404.
    const other = await api('POST', '/api/v1/institutions', { token: state.admin, body: { nombre: `Otro ${run}` } });
    const conflict = await api('PATCH', `/api/v1/institutions/${other.body.data.id}/page`, { token: state.admin, body: { slug } });
    expectStatus(conflict, 409);
    assert.equal(conflict.body.error.code, 'SLUG_TAKEN');
    const auto = await api('PATCH', `/api/v1/institutions/${other.body.data.id}/page`, { token: state.admin, body: { publica: true } });
    expectStatus(auto, 200);
    assert.equal(auto.body.data.slug, `otro-${run}`);
    const empty = await api('GET', `/api/v1/public/colegios/${auto.body.data.slug}`);
    assert.equal(empty.body.data.estadisticas.muestraSuficiente, false);
    assert.equal(empty.body.data.estadisticas.promedioPorcentaje, null);
    expectStatus(await api('PATCH', `/api/v1/institutions/${other.body.data.id}`, { token: state.admin, body: { estado: 'INACTIVA' } }), 200);
    expectStatus(await api('GET', `/api/v1/public/colegios/${auto.body.data.slug}`), 404);
    expectStatus(await api('PATCH', '/api/v1/institutions/00000000-0000-4000-8000-000000000001/page', { token: state.admin, body: { publica: true } }), 409);
  });

  test('estadísticas del gestor institucional', async () => {
    const base = `/api/v1/institutions/${state.institution}/analytics`;
    const get = (path) => api('GET', `${base}${path}`, { token: state.manager, institution: state.institution });
    expectStatus(await api('GET', `${base}/resumen`, { token: state.teacher, institution: state.institution }), 403);
    expectStatus(await api('GET', `${base}/resumen`, { token: state.student }), 403);
    expectStatus(await api('GET', `${base}/resumen`), 401);
    expectStatus(await api('GET', `${base}/resumen`, { token: state.manager }), 403, 'sin X-Institution-Id el gestor no gestiona');

    const summary = await get('/resumen');
    expectStatus(summary, 200);
    assert.equal(summary.body.data.personas.estudiantes, 1);
    assert.equal(summary.body.data.rendimiento.estudiantesEvaluados, 1);
    assert.equal(summary.body.data.rendimiento.participacionPorcentaje, 100);
    assert.equal(Number(summary.body.data.rendimiento.promedioPorcentaje), 50);
    assert.equal(summary.body.data.intentos.porEstado.FINALIZADO, 1);

    const areas = await get('/areas');
    expectStatus(areas, 200);
    assert.ok(areas.body.data.length >= 1);
    assert.equal(areas.body.data.reduce((total, row) => total + row.preguntasEvaluadas, 0), 2);
    const modalities = await get('/modalidades');
    assert.equal(modalities.body.data[0].origen, 'ASIGNADO');
    assert.equal(modalities.body.data[0].intentos, 1);
    const questionnaires = await get('/cuestionarios');
    assert.equal(questionnaires.body.data[0].intentos, 1);
    const classrooms = await get('/aulas');
    assert.equal(classrooms.body.data.find((row) => row.id === state.classroom).matriculados, 1);
    const assignments = await get('/asignaciones');
    assert.equal(assignments.body.data[0].presentaron, 1);
    const trend = await get('/tendencia?granularidad=semana');
    assert.equal(trend.body.data.length, 1);
    const students = await get('/estudiantes?orden=promedio');
    assert.equal(students.body.data[0].intentos, 1);
    assert.equal((await get('/estudiantes?sinActividad=true')).body.data.length, 0);

    // Filtros: otra modalidad / origen / fechas dejan el resultado vacío; valores inválidos => 400.
    assert.equal((await get('/modalidades?origen=LIBRE')).body.data.length, 0);
    assert.equal((await get('/tendencia?desde=2000-01-01&hasta=2000-12-31')).body.data.length, 0);
    for (const path of ['/areas?desde=ayer', '/areas?modalidad=OTRA', '/areas?aulaId=x', '/tendencia?granularidad=dia', '/estudiantes?orden=clave', '/competencias', '/areas?desde=2026-02-01&hasta=2026-01-01']) {
      expectStatus(await get(path), 400);
    }
    const prueba = areas.body.data.find((row) => row.pruebaId).pruebaId;
    expectStatus(await get(`/competencias?pruebaId=${prueba}`), 200);
    // Un gestor de otro colegio no ve estos datos; el administrador sí.
    expectStatus(await api('GET', `${base}/resumen`, { token: state.admin }), 200);
    expectStatus(await api('GET', `/api/v1/institutions/${randomUUID()}/analytics/resumen`, { token: state.admin }), 404);
  });

  test('bitácora de auditoría', async () => {
    const entries = await api('GET', `/api/v1/audit?institutionId=${state.institution}`, { token: state.admin });
    expectStatus(entries, 200);
    const actions = new Set(entries.body.data.map((entry) => entry.accion));
    for (const action of ['CREAR_DESDE_SOLICITUD', 'VINCULAR', 'ACTUALIZAR']) assert.ok(actions.has(action), `falta ${action}`);
    expectStatus(await api('GET', '/api/v1/audit', { token: state.teacher }), 403);
  });
  test('colegios: invitación, alta directa de estudiantes y bloqueo por colegio deshabilitado', async () => {
    const A = state.institution;
    const asManager = (method, path, body) => api(method, path, { token: state.manager, institution: A, body });

    // El coordinador genera el enlace; el estudiante entra con el código y queda activo en el colegio.
    expectStatus(await api('POST', `/api/v1/institutions/${A}/invitations`, { token: state.teacher, institution: A, body: {} }), 403);
    const invitation = await asManager('POST', `/api/v1/institutions/${A}/invitations`, { usosMaximos: 3 });
    expectStatus(invitation, 201);
    const code = invitation.body.data.codigo;
    // Un estudiante ACTIVO que sigue en COLEGIO POR ASIGNAR (cuenta anterior a la regla) entra con el código.
    const legacyEmail = `legacy-${run}@test.local`;
    const legacyId = randomUUID();
    await pool.query(
      `INSERT INTO usuario (id_usuario, id_rol, nombres, apellidos, correo, contrasena_hash, estado, fecha_actualizacion)
       SELECT $1, id_rol, 'Legacy', 'Prueba', $2, $3, 'ACTIVO', CURRENT_TIMESTAMP FROM rol WHERE codigo = 'ESTUDIANTE'`,
      [legacyId, legacyEmail, await (await import('argon2')).default.hash(password)],
    );
    await pool.query(
      `INSERT INTO usuario_institucion (id_usuario_institucion, id_institucion, id_usuario, id_rol_institucional)
       SELECT gen_random_uuid(), '00000000-0000-4000-8000-000000000001', $1, id_rol FROM rol WHERE codigo = 'ESTUDIANTE'`,
      [legacyId],
    );
    const legacy = (await login(legacyEmail)).accessToken;
    expectStatus(await api('POST', '/api/v1/institutions/join', { token: legacy, body: { codigo: 'NOEXISTE1' } }), 400);
    expectStatus(await api('POST', '/api/v1/institutions/join', { token: legacy, body: { codigo: code } }), 201);
    const mine = await api('GET', '/api/v1/users/me/institutions', { token: legacy });
    assert.deepEqual(mine.body.data.filter((item) => item.vinculacion === 'ACTIVA').map((item) => item.id), [A]);
    const again = await api('POST', '/api/v1/institutions/join', { token: legacy, body: { codigo: code } });
    expectStatus(again, 409);
    assert.equal(again.body.error.code, 'ALREADY_MEMBER');
    expectStatus(await api('POST', '/api/v1/institutions/join', { token: state.manager, body: { codigo: code } }), 403);

    // Registro desde el enlace: entra ACTIVO y ya puede iniciar sesión sin aprobación del administrador.
    const invitedEmail = `invitado-${run}@test.local`;
    const registered = await api('POST', '/api/v1/auth/register', { body: { nombres: 'Invitado', apellidos: 'Prueba', correo: invitedEmail, contrasena: password, codigoInvitacion: code } });
    expectStatus(registered, 201);
    assert.equal(registered.body.data.estado, 'ACTIVO');
    await login(invitedEmail);
    // El enlace tenía 3 usos: un cuarto registro con el mismo código falla y no deja cuenta creada.
    const exhaustedEmail = `agotado-${run}@test.local`;
    expectStatus(await api('POST', '/api/v1/auth/register', { body: { nombres: 'x', apellidos: 'y', correo: exhaustedEmail, contrasena: password, codigoInvitacion: code } }), 201);
    const exhausted = await api('POST', '/api/v1/auth/register', { body: { nombres: 'x', apellidos: 'y', correo: `otro-${run}@test.local`, contrasena: password, codigoInvitacion: code } });
    expectStatus(exhausted, 400);
    assert.equal(exhausted.body.error.code, 'INVITATION_INVALID');
    assert.equal((await pool.query(`SELECT 1 FROM usuario WHERE correo = $1`, [`otro-${run}@test.local`])).rowCount, 0);
    const revoked = await asManager('PATCH', `/api/v1/institutions/${A}/invitations/${invitation.body.data.id}`, { activa: false });
    expectStatus(revoked, 200);

    // Alta directa: crea la cuenta si no existe; solo dentro del propio colegio.
    const direct = await asManager('POST', `/api/v1/institutions/${A}/students`, { correo: `directo-${run}@test.local`, nombres: 'Directo', apellidos: 'Prueba', contrasena: password });
    expectStatus(direct, 201);
    assert.equal(direct.body.data.rol, 'ESTUDIANTE');
    await login(`directo-${run}@test.local`);
    expectStatus(await asManager('POST', `/api/v1/institutions/${A}/students`, { correo: `nuevo-${run}@test.local` }), 404);
    const students = await asManager('GET', `/api/v1/institutions/${A}/members?rol=ESTUDIANTE`);
    assert.ok(students.body.data.length >= 3 && students.body.data.every((member) => member.rol === 'ESTUDIANTE'));

    // El colegio comodín está protegido.
    const placeholder = '00000000-0000-4000-8000-000000000001';
    for (const [method, path, body] of [['PATCH', `/institutions/${placeholder}`, { estado: 'BLOQUEADA' }], ['POST', `/institutions/${placeholder}/invitations`, {}], ['POST', `/institutions/${placeholder}/students`, { correo: state.studentEmail }]]) {
      const protectedResponse = await api(method, `/api/v1${path}`, { token: state.admin, body });
      expectStatus(protectedResponse, 409);
      assert.equal(protectedResponse.body.error.code, 'PROTECTED_INSTITUTION');
    }

    // Segundo colegio con su propio coordinador.
    const B = (await api('POST', '/api/v1/institutions', { token: state.admin, body: { nombre: `Colegio B ${run}` } })).body.data.id;
    const managerBEmail = `gestorb-${run}@test.local`;
    const managerB = await api('POST', '/api/v1/auth/register', { body: { nombres: 'Gestor', apellidos: 'B', correo: managerBEmail, contrasena: password } });
    expectStatus(await api('PATCH', `/api/v1/users/${managerB.body.data.id}`, { token: state.admin, body: { estado: 'ACTIVO', rol: 'GESTOR_INSTITUCIONAL', institucionId: B } }), 200);
    expectStatus(await api('POST', `/api/v1/institutions/${B}/members`, { token: state.admin, body: { correo: managerBEmail, rol: 'GESTOR_INSTITUCIONAL' } }), 201);
    const tokenB = (await login(managerBEmail)).accessToken;
    expectStatus(await api('POST', `/api/v1/institutions/${B}/students`, { token: state.manager, institution: A, body: { correo: state.studentEmail } }), 403);
    // Un estudiante no puede estar activo en dos colegios.
    const twice = await api('POST', `/api/v1/institutions/${B}/students`, { token: tokenB, institution: B, body: { correo: state.studentEmail } });
    expectStatus(twice, 409);
    assert.equal(twice.body.error.code, 'ALREADY_IN_OTHER_INSTITUTION');

    // Preguntas: el coordinador crea, publica y archiva solo las de su colegio.
    const question = (enunciado) => ({
      tipoPreguntaId: state.tipo, dificultadId: state.dificultad, enunciado,
      opciones: [{ letra: 'A', contenido: '2', orden: 1 }, { letra: 'B', contenido: '3', orden: 2 }], respuestaCorrecta: 'A',
    });
    const missingHeader = await api('POST', '/api/v1/questions', { token: state.manager, body: question('sin colegio') });
    expectStatus(missingHeader, 400);
    assert.equal(missingHeader.body.error.code, 'INSTITUTION_REQUIRED');
    expectStatus(await api('POST', '/api/v1/questions', { token: state.manager, institution: A, body: { ...question('ajena'), institucionId: B } }), 403);
    const own = await asManager('POST', '/api/v1/questions', question('Pregunta del colegio A'));
    expectStatus(own, 201);
    expectStatus(await asManager('POST', `/api/v1/questions/${own.body.data.versionId}/publish`), 200);
    const detail = await asManager('GET', `/api/v1/questions/${own.body.data.versionId}`);
    assert.equal(detail.body.data.institucionId, A);
    assert.equal(detail.body.data.clave.letra, 'A');
    // El coordinador del colegio B no la ve, no la publica ni la archiva.
    expectStatus(await api('GET', `/api/v1/questions/${own.body.data.versionId}`, { token: tokenB, institution: B }), 404);
    expectStatus(await api('POST', `/api/v1/questions/${own.body.data.versionId}/archive`, { token: tokenB, institution: B }), 409);
    const listB = await api('GET', '/api/v1/questions', { token: tokenB, institution: B });
    assert.ok(!listB.body.data.some((item) => item.id === own.body.data.versionId));
    // El coordinador no archiva preguntas globales; el administrador sí las ve todas.
    expectStatus(await asManager('POST', `/api/v1/questions/${state.questions[1]}/archive`), 409);
    const adminList = await api('GET', '/api/v1/questions?limit=200', { token: state.admin });
    assert.ok(adminList.body.data.some((item) => item.id === own.body.data.versionId));

    // Pruebas: un cuestionario global solo lo ve el estudiante del colegio si el administrador lo habilita.
    expectStatus(await api('GET', `/api/v1/questionnaires/${state.questionnaire}`, { token: state.student }), 404);
    expectStatus(await asManager('POST', `/api/v1/institutions/${A}/questionnaires`, { cuestionarioId: state.questionnaire }), 403);
    expectStatus(await api('POST', `/api/v1/institutions/${A}/questionnaires`, { token: state.admin, body: { cuestionarioId: state.questionnaire } }), 201);
    expectStatus(await api('GET', `/api/v1/questionnaires/${state.questionnaire}`, { token: state.student }), 200);
    expectStatus(await api('POST', '/api/v1/attempts/free', { token: state.student, body: { cuestionarioId: state.questionnaire } }), 201);
    expectStatus(await api('DELETE', `/api/v1/institutions/${A}/questionnaires/${state.questionnaire}`, { token: state.admin }), 204);
    expectStatus(await api('GET', `/api/v1/questionnaires/${state.questionnaire}`, { token: state.student }), 404);

    // El coordinador arma su propia prueba (plantilla + cuestionario) con preguntas de su colegio.
    const template = await asManager('POST', '/api/v1/templates', { modalidadId: state.modalidad, nombre: `Plantilla A ${run}`, sesiones: [{ pruebaId: state.math, numeroSesion: 1, cantidadPreguntas: 1, duracionMinutos: 20, orden: 1 }] });
    expectStatus(template, 201);
    const own1 = await asManager('POST', '/api/v1/questionnaires', { plantillaId: template.body.data.id, nombre: `Prueba A ${run}` });
    expectStatus(own1, 201);
    assert.equal(own1.body.data.institucionId, A);
    const qid = own1.body.data.id;
    const session = await asManager('POST', `/api/v1/questionnaires/${qid}/sessions`, { numeroSesion: 1, nombre: 'S1', duracionMinutos: 20, orden: 1 });
    expectStatus(await asManager('POST', `/api/v1/questionnaires/${qid}/sessions/${session.body.data.id}/items`, { versionPreguntaId: own.body.data.versionId, orden: 1 }), 201);
    expectStatus(await asManager('POST', `/api/v1/questionnaires/${qid}/publish`), 200);
    expectStatus(await api('GET', `/api/v1/questionnaires/${qid}`, { token: state.student }), 200);
    expectStatus(await api('GET', `/api/v1/questionnaires/${qid}`, { token: tokenB, institution: B }), 404);
    // Una pregunta del colegio A no entra en un cuestionario global del administrador.
    const globalQ = await api('POST', '/api/v1/questionnaires', { token: state.admin, body: { plantillaId: template.body.data.id, nombre: `Global ${run}` } });
    expectStatus(globalQ, 400);
    expectStatus(await asManager('PATCH', `/api/v1/questionnaires/${qid}`, { estado: 'ARCHIVADO' }), 200);
    expectStatus(await api('GET', `/api/v1/questionnaires/${qid}`, { token: state.student }), 404);

    // Colegio deshabilitado: bloquea a sus usuarios (login y peticiones) hasta que se reactive.
    const bToken = (await api('POST', '/api/v1/auth/login', { body: { correo: managerBEmail, contrasena: password } })).body.data;
    expectStatus(await api('PATCH', `/api/v1/institutions/${B}`, { token: tokenB, institution: B, body: { estado: 'BLOQUEADA' } }), 403);
    expectStatus(await api('PATCH', `/api/v1/institutions/${A}`, { token: state.admin, body: { estado: 'BLOQUEADA' } }), 200);
    for (const token of [state.student, state.manager, state.teacher]) {
      const blocked = await api('GET', '/api/v1/auth/me', { token });
      expectStatus(blocked, 403);
      assert.equal(blocked.body.error.code, 'SCHOOL_DISABLED');
    }
    const blockedLogin = await api('POST', '/api/v1/auth/login', { body: { correo: state.studentEmail, contrasena: password } });
    expectStatus(blockedLogin, 403);
    assert.equal(blockedLogin.body.error.code, 'SCHOOL_DISABLED');
    expectStatus(await api('POST', '/api/v1/auth/refresh', { body: { refreshToken: bToken.refreshToken } }), 200);
    expectStatus(await api('GET', '/api/v1/auth/me', { token: state.admin }), 200);
    expectStatus(await api('PATCH', `/api/v1/institutions/${A}`, { token: state.admin, body: { estado: 'ACTIVA' } }), 200);
    expectStatus(await api('GET', '/api/v1/auth/me', { token: state.student }), 200);
  });
});
