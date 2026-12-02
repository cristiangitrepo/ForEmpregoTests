'use strict';
document.addEventListener('DOMContentLoaded', () => {
    // Referencias a los elementos del DOM
    const testSelector = document.getElementById('testSelector');
    const examPanel = document.getElementById('examPanel');
    const resultPanel = document.getElementById('resultPanel');
    const loadingMessage = document.getElementById('loadingMessage');
    const errorMessage = document.getElementById('errorMessage');

    const examTitle = document.getElementById('examTitle');
    const examDescription = document.getElementById('examDescription');
    const currentQuestionEl = document.getElementById('currentQuestion');
    const totalQuestionsEl = document.getElementById('totalQuestions');
    const progressPercentage = document.getElementById('progressPercentage');
    const progressFill = document.getElementById('progressFill');

    const questionTextEl = document.getElementById('questionText');
    const questionTranslationEl = document.getElementById('questionTranslation');
    const optionsList = document.getElementById('optionsList');

    const prevButton = document.getElementById('prevButton');
    const nextButton = document.getElementById('nextButton');
    const finishButton = document.getElementById('finishButton');
    const answeredInfo = document.getElementById('answeredInfo');

    const scorePercentage = document.getElementById('scorePercentage');
    const correctAnswersEl = document.getElementById('correctAnswers');
    const incorrectAnswersEl = document.getElementById('incorrectAnswers');
    const unansweredAnswersEl = document.getElementById('unansweredAnswers');
    const resultMessage = document.getElementById('resultMessage');

    const reviewButton = document.getElementById('reviewButton');
    const restartButton = document.getElementById('restartButton');

    const examTimerEl = document.getElementById('examTimer');
    const timerLabelEl = document.getElementById('timerLabel');
    const examDurationEl = document.getElementById('examDuration');
    const rankingStatusEl = document.getElementById('rankingStatus');

    const examSelector = document.querySelector('.exam-selector');
    const rankingPanel = document.getElementById('rankingPanel');
    const rankingButton = document.getElementById('rankingButton');
    const rankingFilter = document.getElementById('rankingFilter');
    const rankingBody = document.getElementById('rankingBody');
    const rankingEmpty = document.getElementById('rankingEmpty');
    const rankingNote = document.getElementById('rankingNote');

    // Estado de la aplicación
    let currentExamData = null;
    let currentExamFile = '';
    let currentQuestionIndex = 0;
    let userAnswers = {}; // Almacena la opción seleccionada por índice de pregunta: { 0: optionId, 1: optionId, ... }
    let isReviewMode = false;
    let timerStart = 0;
    let timerInterval = null;
    let finalDurationMs = 0;
    let examFinished = false;
    let panelsBeforeRanking = [];
    const exams = new Map();
    Ranking.init(exams); // el mapa se rellena al cargar el catálogo
    const userId = Ranking.getUserId();
    document.getElementById('headerUserId').textContent = userId;

    document.getElementById('backToResults').addEventListener('click', evaluateExam);
    document.querySelectorAll('[data-choose-exam]').forEach(button => button.addEventListener('click', () => {
        stopTimer();
        examPanel.hidden = resultPanel.hidden = true;
        document.querySelector('.exam-selector').hidden = false;
        testSelector.value = '';
        testSelector.focus();
    }));

    // 1. Cargar el índice de exámenes al iniciar
    loadExamIndex();

    async function loadExamIndex() {
        showLoading(true);
        testSelector.disabled = true;
        hideError();
        try {
            const catalog = await ExamCatalog.load();
            populateTestSelector(catalog.exams);
            if (catalog.errors.length) showError(catalog.errors.join(' '));
            if (!catalog.exams.length) showError('No hay exámenes válidos disponibles.');
        } catch (error) {
            showError('Error al cargar los exámenes disponibles: ' + error.message);
            testSelector.innerHTML = '<option value="">Error al cargar</option>';
        } finally {
            showLoading(false);
            testSelector.disabled = exams.size === 0;
        }
    }

    function populateTestSelector(tests) {
        testSelector.innerHTML = '<option value="">-- Selecciona un examen --</option>';
        tests.forEach(({ file, exam }) => {
            exams.set(file, exam);
            const option = document.createElement('option');
            option.value = file;
            option.textContent = exam.titulo;
            testSelector.appendChild(option);
            rankingFilter.appendChild(option.cloneNode(true));
        });
    }

    // Evento de selección de examen
    testSelector.addEventListener('change', async (e) => {
        const selectedFile = e.target.value;
        if (!selectedFile) return;

        await loadExamContent(selectedFile);
    });

    async function loadExamContent(fileName) {
        showLoading(true);
        hideError();
        try {
            currentExamData = exams.get(fileName);
            if (!currentExamData) throw new Error('Examen no disponible.');
            currentExamFile = fileName;
            initExam();
        } catch (error) {
            showError('Error al cargar el contenido del test: ' + error.message);
        } finally {
            showLoading(false);
        }
    }

    function initExam() {
        currentQuestionIndex = 0;
        userAnswers = {};
        isReviewMode = false;

        examTitle.textContent = currentExamData.titulo;
        examDescription.textContent = currentExamData.descripcion || '';
        totalQuestionsEl.textContent = currentExamData.preguntas.length;

        document.querySelector('.exam-selector').hidden = true;
        resultPanel.hidden = true;
        examPanel.hidden = false;
        finishButton.hidden = true;
        nextButton.hidden = false;

        examFinished = false;
        rankingStatusEl.textContent = '';
        startTimer();
        renderQuestion();
    }

    // Cronómetro del examen: se calcula con la hora real para no perder
    // precisión aunque el navegador ralentice los intervalos en segundo plano.
    function startTimer() {
        stopTimer();
        timerStart = Date.now();
        finalDurationMs = 0;
        timerLabelEl.textContent = 'Tiempo';
        examTimerEl.textContent = Ranking.formatDuration(0);
        timerInterval = setInterval(() => {
            examTimerEl.textContent = Ranking.formatDuration(Date.now() - timerStart);
        }, 1000);
    }

    function stopTimer() {
        if (timerInterval === null) return finalDurationMs;
        clearInterval(timerInterval);
        timerInterval = null;
        finalDurationMs = Date.now() - timerStart;
        return finalDurationMs;
    }

    function renderQuestion() {
        const questionData = currentExamData.preguntas[currentQuestionIndex];
        
        const currentQuestionIndexEl = currentQuestionIndex + 1;
        currentQuestionEl.textContent = currentQuestionIndexEl;
        questionTextEl.textContent = questionData.pregunta;
        
        if (questionData.traduccion) {
            questionTranslationEl.textContent = questionData.traduccion;
            questionTranslationEl.hidden = false;
        } else {
            questionTranslationEl.hidden = true;
        }

        // Renderizar opciones
        optionsList.innerHTML = '';
        questionData.opciones.forEach((option, optionIndex) => {
            const label = document.createElement('label');
            label.className = 'option-card'; // Asumiendo clases estándar o personalizadas
            label.style.animationDelay = `${optionIndex * 0.07}s`;

            const input = document.createElement('input');
            input.type = 'radio';
            input.name = `question_${currentQuestionIndex}`;
            input.value = option.id;
            
            // Verificar si ya fue respondida previamente
            if (userAnswers[currentQuestionIndex] === option.id) {
                input.checked = true;
            }

            // Si estamos en modo revisión, deshabilitar y mostrar colores de corrección
            if (isReviewMode) {
                input.disabled = true;
                if (option.correcta) {
                    label.classList.add('correct-option');
                } else if (userAnswers[currentQuestionIndex] === option.id && !option.correcta) {
                    label.classList.add('incorrect-option');
                }
            }

            input.addEventListener('change', () => {
                if (!isReviewMode) {
                    userAnswers[currentQuestionIndex] = option.id;
                    updateProgress();
                }
            });

            const contentDiv = document.createElement('span');
            contentDiv.className = 'option-text';
            
            const textStrong = document.createElement('strong');
            textStrong.textContent = option.enunciado;
            contentDiv.appendChild(textStrong);

            if (option.traduccion) {
                const subP = document.createElement('small');
                subP.textContent = option.traduccion;
                contentDiv.appendChild(subP);
            }

            label.appendChild(input);
            const letter = document.createElement('span');
            letter.className = 'option-letter';
            letter.textContent = String.fromCharCode(65 + optionIndex);
            letter.setAttribute('aria-hidden', 'true');
            const indicator = document.createElement('span');
            indicator.className = 'radio-indicator';
            indicator.setAttribute('aria-hidden', 'true');
            if (isReviewMode && (option.correcta || input.checked)) {
                const status = document.createElement('small');
                status.textContent = option.correcta ? 'Respuesta correcta' : 'Tu respuesta: incorrecta';
                contentDiv.appendChild(status);
            }
            label.appendChild(letter);
            label.appendChild(contentDiv);
            label.appendChild(indicator);
            optionsList.appendChild(label);
        });

        // Actualizar botones de navegación
        prevButton.disabled = currentQuestionIndex === 0;
        
        if (currentQuestionIndex === currentExamData.preguntas.length - 1) {
            nextButton.hidden = true;
            finishButton.hidden = isReviewMode; // Si estamos revisando, ocultamos finalizar
        } else {
            nextButton.hidden = false;
            finishButton.hidden = true;
        }

        updateProgress();
        document.getElementById('backToResults').hidden = !isReviewMode;
        questionTextEl.focus();
    }

    function updateProgress() {
        const total = currentExamData.preguntas.length;
        const answeredCount = Object.keys(userAnswers).length;
        const percentage = Math.round((answeredCount / total) * 100);

        progressPercentage.textContent = `${percentage}%`;
        progressFill.style.width = `${percentage}%`;
        document.getElementById('progressBar').setAttribute('aria-valuenow', percentage);

        answeredInfo.textContent = `${answeredCount} de ${total} respuestas seleccionadas`;
    }

    // Navegación Siguiente / Anterior
    nextButton.addEventListener('click', () => {
        if (currentQuestionIndex < currentExamData.preguntas.length - 1) {
            currentQuestionIndex++;
            renderQuestion();
        }
    });

    prevButton.addEventListener('click', () => {
        if (currentQuestionIndex > 0) {
            currentQuestionIndex--;
            renderQuestion();
        }
    });

    // Finalizar examen y corregir
    finishButton.addEventListener('click', finishExam);

    function finishExam() {
        if (examFinished) return evaluateExam();
        examFinished = true;
        const durationMs = stopTimer();
        const result = evaluateExam();
        submitResult({ ...result, durationMs });
    }

    function submitResult(result) {
        try {
            const response = Ranking.submit({
                test: currentExamFile,
                answers: { ...userAnswers },
                durationMs: result.durationMs
            });
            const position = response.position
                ? `Posición ${response.position} de ${Ranking.SIZE} en el ranking.`
                : `Fuera de las ${Ranking.SIZE} primeras posiciones del ranking.`;
            const sharing = !response.improved ? ''
                : response.peers
                    ? ` Resultado enviado a ${response.peers} ${response.peers === 1 ? 'nodo conectado' : 'nodos conectados'}.`
                    : ' Se compartirá con la red cuando te conectes a otro nodo.';
            rankingStatusEl.textContent = (response.improved
                ? position
                : `No has mejorado tu mejor resultado en este test. ${position}`) + sharing;
        } catch (error) {
            rankingStatusEl.textContent = 'No se pudo guardar el resultado en el ranking: ' + error.message;
        }
    }

    function evaluateExam() {
        let correctCount = 0;
        let incorrectCount = 0;
        let unansweredCount = 0;

        currentExamData.preguntas.forEach((q, index) => {
            const userAnswer = userAnswers[index];
            if (userAnswer === undefined) {
                unansweredCount++;
            } else {
                const correctOption = q.opciones.find(opt => opt.correcta);
                if (correctOption && correctOption.id === userAnswer) {
                    correctCount++;
                } else {
                    incorrectCount++;
                }
            }
        });

        const total = currentExamData.preguntas.length;
        const score = Math.round((correctCount / total) * 100);

        // Mostrar resultados en el panel
        scorePercentage.textContent = `${score}%`;
        correctAnswersEl.textContent = correctCount;
        incorrectAnswersEl.textContent = incorrectCount;
        unansweredAnswersEl.textContent = unansweredCount;
        examDurationEl.textContent = Ranking.formatDuration(finalDurationMs);

        if (score >= 50) {
            resultMessage.textContent = '¡Excelente trabajo! Has superado el examen con éxito.';
        } else {
            resultMessage.textContent = 'Puedes repasar los conceptos e intentarlo de nuevo para mejorar tu nota.';
        }

        examPanel.hidden = true;
        resultPanel.hidden = false;
        document.getElementById('resultHeading').focus();

        return {
            total,
            correct: correctCount,
            incorrect: incorrectCount,
            unanswered: unansweredCount,
            score
        };
    }

    // Botón de revisar respuestas
    reviewButton.addEventListener('click', () => {
        isReviewMode = true;
        timerLabelEl.textContent = 'Duración';
        examTimerEl.textContent = Ranking.formatDuration(finalDurationMs);
        currentQuestionIndex = 0;
        resultPanel.hidden = true;
        examPanel.hidden = false;
        finishButton.hidden = true;
        nextButton.hidden = false;
        renderQuestion();
    });

    // Botón de repetir / reiniciar examen
    restartButton.addEventListener('click', () => {
        initExam();
    });

    // ===== Vista de ranking =====
    rankingButton.addEventListener('click', () => (rankingPanel.hidden ? openRanking() : closeRanking()));
    document.querySelectorAll('[data-open-ranking]').forEach(button => button.addEventListener('click', () => {
        rankingFilter.value = currentExamFile;
        openRanking();
    }));
    document.getElementById('rankingClose').addEventListener('click', closeRanking);
    rankingFilter.addEventListener('change', loadRanking);
    // Los resultados que llegan de otros nodos refrescan la tabla al momento
    Ranking.onChange(() => {
        if (!rankingPanel.hidden) loadRanking();
    });

    function openRanking() {
        // Se recuerdan los paneles visibles para volver al mismo punto (el cronómetro sigue corriendo)
        panelsBeforeRanking = [examSelector, examPanel, resultPanel].filter(panel => !panel.hidden);
        panelsBeforeRanking.forEach(panel => { panel.hidden = true; });
        rankingPanel.hidden = false;
        rankingButton.setAttribute('aria-expanded', 'true');
        document.getElementById('rankingHeading').focus();
        loadRanking();
    }

    function closeRanking() {
        rankingPanel.hidden = true;
        rankingButton.setAttribute('aria-expanded', 'false');
        (panelsBeforeRanking.length ? panelsBeforeRanking : [examSelector]).forEach(panel => { panel.hidden = false; });
        rankingButton.focus();
    }

    function loadRanking() {
        renderRanking(Ranking.list(rankingFilter.value));
        rankingNote.textContent = `Actualizado a las ${new Date().toLocaleTimeString()}. Tu ID es ${userId}.`;
    }

    function renderRanking(entries) {
        rankingBody.replaceChildren(...entries.map(entry => {
            const row = document.createElement('tr');
            if (entry.userId === userId) row.className = 'is-current-user';
            const medal = ['🥇', '🥈', '🥉'][entry.position - 1];
            const cells = [
                medal ? `${medal} ${entry.position}` : entry.position,
                entry.userId + (entry.userId === userId ? ' (tú)' : ''),
                entry.testTitle || exams.get(entry.test)?.titulo || entry.test,
                entry.correct,
                entry.incorrect,
                `${entry.score}%`,
                Ranking.formatDuration(entry.durationMs)
            ];
            cells.forEach((value, index) => {
                const cell = document.createElement(index === 0 ? 'th' : 'td');
                if (index === 0) cell.scope = 'row';
                cell.textContent = value;
                row.appendChild(cell);
            });
            return row;
        }));
        rankingEmpty.hidden = entries.length > 0;
    }

    // Funciones auxiliares de UI
    function showLoading(show) {
        if (loadingMessage) loadingMessage.hidden = !show;
    }

    function showError(message) {
        if (errorMessage) {
            errorMessage.textContent = message;
            errorMessage.hidden = false;
        }
    }

    function hideError() {
        if (errorMessage) {
            errorMessage.hidden = true;
            errorMessage.textContent = '';
        }
    }
});
