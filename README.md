# TestPlatform

[https://cristiangitrepo.github.io/TestPlatform/](https://cristiangitrepo.github.io/ForEmpregoTests/)

## Catálogo de exámenes

El selector y el administrador leen los tests de `data` y muestran el campo `titulo` de cada JSON. `data/test.json` es un índice antiguo que ya no se utiliza.

Los servidores estáticos no permiten enumerar carpetas desde JavaScript. `scripts/build-catalog.ps1` descubre los JSON de `data` y genera `data/catalog.json` con sus nombres, excluyendo el propio catálogo y `test.json`.

Tras añadir, renombrar o eliminar archivos, regenera el catálogo desde la raíz:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/build-catalog.ps1
```

El workflow `.github/workflows/pages.yml` lo genera automáticamente al publicar cambios de `main`. Configura GitHub Pages con origen **GitHub Actions** para utilizarlo. Este cambio no se ha desplegado desde esta sesión.

Para probar en local, sirve la carpeta mediante HTTP. Abrir el HTML con `file://` no permite cargar los JSON mediante `fetch`.

## Administrador

El administrador carga el catálogo publicado y conserva los cambios como borradores en `localStorage`. Guardar o eliminar no modifica el repositorio. Los errores de almacenamiento se notifican sin descartar el contenido del formulario.

Para publicar un test, expórtalo, coloca su JSON en `data` y sube los cambios. Para actualizar uno existente, sustituye su archivo original. El siguiente despliegue descubrirá los archivos y mostrará sus títulos; en local, regenera el catálogo cuando cambien los nombres de archivo.

Los tests necesitan título, al menos una pregunta, dos opciones o más por pregunta, IDs únicos por pregunta y exactamente una opción correcta. La descripción y las traducciones son opcionales.

## Cronómetro

Durante el examen se muestra el tiempo transcurrido. Al finalizar, el panel de resultados incluye la duración total, y la revisión de respuestas muestra esa misma duración.

## Ranking peer to peer

Cada navegador recibe un ID único (`USR-XXXXXXXX`) que se guarda en `localStorage` y aparece en la cabecera. El botón **Ranking** muestra las 100 mejores posiciones con el ID de usuario, el test, los aciertos, los fallos, la puntuación (porcentaje de aciertos) y el tiempo. Se guarda el mejor resultado de cada usuario en cada test. Los empates se resuelven por aciertos, menos fallos, menos tiempo y fecha.

El ranking no usa ningún servidor propio. Se organiza en salas identificadas por un **ID de sesión** de 8 letras mayúsculas y números, por ejemplo `K7M2QX9A`. Ambas opciones están en *Ranking › Red peer to peer*:

- **Generar ID**: el equipo crea una sala y hace de anfitrión, es decir, de nodo central de la red. Debe mantener la página abierta.
- **Unirse**: los demás escriben el ID y se conectan al anfitrión.

Funcionamiento (`assets/js/p2p.js`):

- Los resultados viajan directamente entre navegadores por **WebRTC DataChannels**, sin pasar por ningún servidor.
- Un navegador no puede aceptar conexiones entrantes. Por eso, para emparejarse, el anfitrión y cada invitado intercambian unos 2 KB de datos de conexión WebRTC a través de un **broker MQTT público** (`assets/js/mqtt.js`, cliente MQTT 3.1.1 sobre WebSocket sin librerías). El ID de sesión es el nombre de la sala en el broker.
- El invitado cierra su conexión con el broker en cuanto conecta. El anfitrión la mantiene abierta para aceptar a nuevos equipos.
- Los brokers están en la constante `BROKERS` de `p2p.js`. El anfitrión escucha en todos los disponibles y el invitado los prueba en orden.

La propagación funciona por *gossip* (`assets/js/ranking.js`):

- Al conectarse, cada invitado y el anfitrión se envían todos los resultados que conocen.
- Al terminar un examen, el resultado se envía al anfitrión, que lo reenvía al resto de invitados.
- Cada nodo guarda en su `localStorage` los resultados nuevos o mejores.
- Lo que no cambia nada no se reenvía, de modo que la propagación termina.

Cada nodo vuelve a corregir los resultados recibidos con sus propios JSON de `data`, así que no acepta notas manipuladas.

Limitaciones:

- **Internet:** el emparejamiento depende de un broker público gratuito. Después, el tráfico va solo por la red local, porque no hay servidores STUN/TURN.
- **Lo que ve el broker:** cualquiera que escuche en él puede leer los datos de conexión WebRTC, que no incluyen resultados, e intentar unirse a una sala si conoce o adivina su ID.
- **Anfitrión:** si el anfitrión cierra la página, la sala desaparece. Los resultados guardados se conservan, pero hay que crear una sala nueva y volver a unirse. Los invitados que recarguen la página pueden volver a unirse con el mismo ID mientras la sala siga abierta.
- **Identidad:** el ID de usuario no está autenticado.
