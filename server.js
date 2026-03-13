const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.static(path.join(__dirname, 'public')));

// ─── Word list ──────────────────────────────────────────────────────────────
const WORDS = [
  'chat','chien','maison','voiture','soleil','arbre','fleur','montagne','plage','bateau',
  'avion','pizza','guitare','vélo','chapeau','crayon','nuage','dragon','château','robot',
  'étoile','fusée','parapluie','ballon','cactus','phare','pieuvre','crocodile','licorne','fantôme',
  'igloo','volcan','arc-en-ciel','tornado','requin','flamant','pingouin','cactus','tornado','sorcière',
  'chevalier','pirate','astronaute','chef','cowboy','ninja','zombie','vampire','sirène','fée',
  'hamburger','glace','sushi','taco','baguette','croissant','café','bière','champagne','pastèque',
  'smartphone','télévision','ordinateur','casque','manette','clavier','souris','imprimante','tablette','drone',
  'bibliothèque','pharmacie','boulangerie','cinéma','musée','stade','piscine','hôpital','école','tour Eiffel',
];

function getRandomWords(n = 3) {
  const shuffled = [...WORDS].sort(() => Math.random() - 0.5);
  return shuffled.slice(0, n);
}

// ─── Room management ────────────────────────────────────────────────────────
const rooms = {}; // roomId -> room state

function createRoom(roomId) {
  return {
    id: roomId,
    players: [],       // { id, name, score, isDrawing }
    state: 'lobby',    // lobby | choosing | drawing | roundEnd | gameEnd
    currentWord: null,
    currentDrawerIndex: 0,
    round: 1,
    maxRounds: 3,
    timer: null,
    timeLeft: 80,
    wordChoices: [],
    correctGuessers: [],
    drawHistory: [],   // array of draw commands to replay for late joiners
  };
}

function getRoomSafe(roomId) {
  if (!rooms[roomId]) rooms[roomId] = createRoom(roomId);
  return rooms[roomId];
}

function broadcastRoom(roomId) {
  const room = rooms[roomId];
  if (!room) return;
  io.to(roomId).emit('room:update', {
    players: room.players,
    state: room.state,
    round: room.round,
    maxRounds: room.maxRounds,
    timeLeft: room.timeLeft,
    currentDrawerId: room.players[room.currentDrawerIndex]?.id ?? null,
  });
}

function startTimer(roomId, seconds, onEnd) {
  const room = rooms[roomId];
  if (!room) return;
  clearInterval(room.timer);
  room.timeLeft = seconds;
  room.timer = setInterval(() => {
    room.timeLeft--;
    io.to(roomId).emit('timer', room.timeLeft);
    if (room.timeLeft <= 0) {
      clearInterval(room.timer);
      onEnd();
    }
  }, 1000);
}

function startDrawingPhase(roomId) {
  const room = rooms[roomId];
  if (!room) return;

  room.correctGuessers = [];
  room.drawHistory = [];
  room.state = 'choosing';
  room.wordChoices = getRandomWords(3);

  const drawer = room.players[room.currentDrawerIndex];
  if (!drawer) { endGame(roomId); return; }

  broadcastRoom(roomId);

  // Send word choices only to the drawer
  io.to(drawer.id).emit('word:choices', room.wordChoices);

  // Others see "choosing..."
  room.players.forEach(p => {
    if (p.id !== drawer.id) {
      io.to(p.id).emit('hint:update', { hint: '???', length: 0 });
    }
  });

  // Auto-pick after 15s if drawer doesn't choose
  room.timer = setTimeout(() => {
    if (room.state === 'choosing') {
      chooseWord(roomId, room.wordChoices[0]);
    }
  }, 15000);
}

function chooseWord(roomId, word) {
  const room = rooms[roomId];
  if (!room) return;
  clearTimeout(room.timer);

  room.currentWord = word;
  room.state = 'drawing';

  const drawer = room.players[room.currentDrawerIndex];

  // Drawer gets the full word
  io.to(drawer.id).emit('word:chosen', { word });

  // Others get a hint (underscores)
  const hint = word.replace(/[^ -]/g, '_');
  room.players.forEach(p => {
    if (p.id !== drawer.id) {
      io.to(p.id).emit('hint:update', { hint, length: word.length });
    }
  });

  broadcastRoom(roomId);

  startTimer(roomId, 80, () => endRound(roomId, false));
}

function buildHint(word, revealed = []) {
  return word.split('').map((ch, i) => (ch === ' ' || revealed.includes(i)) ? ch : '_').join('');
}

function endRound(roomId, allGuessed) {
  const room = rooms[roomId];
  if (!room) return;
  clearInterval(room.timer);

  room.state = 'roundEnd';
  broadcastRoom(roomId);

  io.to(roomId).emit('round:end', {
    word: room.currentWord,
    players: room.players,
  });

  setTimeout(() => nextTurn(roomId), 5000);
}

function nextTurn(roomId) {
  const room = rooms[roomId];
  if (!room) return;

  room.currentDrawerIndex++;

  if (room.currentDrawerIndex >= room.players.length) {
    room.currentDrawerIndex = 0;
    room.round++;
  }

  if (room.round > room.maxRounds) {
    endGame(roomId);
    return;
  }

  startDrawingPhase(roomId);
}

function endGame(roomId) {
  const room = rooms[roomId];
  if (!room) return;
  clearInterval(room.timer);

  room.state = 'gameEnd';
  broadcastRoom(roomId);

  const sorted = [...room.players].sort((a, b) => b.score - a.score);
  io.to(roomId).emit('game:end', { players: sorted });

  // Reset after 15s
  setTimeout(() => {
    if (rooms[roomId]) {
      rooms[roomId].state = 'lobby';
      rooms[roomId].round = 1;
      rooms[roomId].currentDrawerIndex = 0;
      rooms[roomId].players.forEach(p => p.score = 0);
      broadcastRoom(roomId);
    }
  }, 15000);
}

// ─── User presence ──────────────────────────────────────────────────────────
const connectedUsers = new Map(); // tag -> { socketId, pseudo, gender, tag }

function broadcastPresence() {
  const online = Array.from(connectedUsers.values()).map(u => ({ tag: u.tag, pseudo: u.pseudo }));
  io.emit('users:presence', online);
}

// ─── Socket events ──────────────────────────────────────────────────────────
io.on('connection', (socket) => {
  let currentRoom = null;
  let playerName = null;

  socket.on('room:join', ({ roomId, name }) => {
    currentRoom = roomId;
    playerName = name.trim().slice(0, 16) || 'Anonyme';

    const room = getRoomSafe(roomId);

    // Prevent joining mid-game (allow spectating if you want, here we block)
    if (room.state !== 'lobby' && room.state !== 'gameEnd') {
      socket.emit('error', { msg: 'La partie est déjà en cours !' });
      return;
    }

    // Add player
    room.players.push({ id: socket.id, name: playerName, score: 0, isDrawing: false });
    socket.join(roomId);

    socket.emit('room:joined', { roomId, playerId: socket.id });
    broadcastRoom(roomId);

    io.to(roomId).emit('chat:message', {
      type: 'system',
      text: `${playerName} a rejoint la salle !`,
    });
  });

  socket.on('game:start', ({ roomId }) => {
    const room = rooms[roomId];
    if (!room) return;
    if (room.players.length < 2) {
      socket.emit('error', { msg: 'Il faut au moins 2 joueurs pour démarrer !' });
      return;
    }
    if (room.players[0].id !== socket.id) {
      socket.emit('error', { msg: 'Seul le premier joueur peut démarrer.' });
      return;
    }
    room.players.forEach(p => p.score = 0);
    room.round = 1;
    room.currentDrawerIndex = 0;
    startDrawingPhase(roomId);
  });

  socket.on('word:pick', ({ roomId, word }) => {
    const room = rooms[roomId];
    if (!room || room.state !== 'choosing') return;
    const drawer = room.players[room.currentDrawerIndex];
    if (!drawer || drawer.id !== socket.id) return;
    if (!room.wordChoices.includes(word)) return;
    chooseWord(roomId, word);
  });

  socket.on('draw', ({ roomId, data }) => {
    const room = rooms[roomId];
    if (!room || room.state !== 'drawing') return;
    const drawer = room.players[room.currentDrawerIndex];
    if (!drawer || drawer.id !== socket.id) return;
    room.drawHistory.push(data);
    socket.to(roomId).emit('draw', data);
  });

  socket.on('canvas:clear', ({ roomId }) => {
    const room = rooms[roomId];
    if (!room) return;
    const drawer = room.players[room.currentDrawerIndex];
    if (!drawer || drawer.id !== socket.id) return;
    room.drawHistory = [];
    socket.to(roomId).emit('canvas:clear');
  });

  socket.on('canvas:fill', ({ roomId, color }) => {
    const room = rooms[roomId];
    if (!room) return;
    const drawer = room.players[room.currentDrawerIndex];
    if (!drawer || drawer.id !== socket.id) return;
    room.drawHistory.push({ type: 'fill', color });
    socket.to(roomId).emit('canvas:fill', { color });
  });

  socket.on('chat:guess', ({ roomId, text }) => {
    const room = rooms[roomId];
    if (!room || room.state !== 'drawing') return;

    const player = room.players.find(p => p.id === socket.id);
    if (!player) return;

    const drawer = room.players[room.currentDrawerIndex];
    if (drawer && drawer.id === socket.id) return; // drawer can't guess

    if (room.correctGuessers.includes(socket.id)) return; // already guessed

    const guess = text.trim().toLowerCase();
    const answer = room.currentWord.toLowerCase();

    if (guess === answer) {
      room.correctGuessers.push(socket.id);

      // Score: faster = more points, max 500
      const elapsed = 80 - room.timeLeft;
      const pts = Math.max(50, Math.round(500 - elapsed * 5));
      player.score += pts;

      // Drawer also gets points
      if (drawer) drawer.score += Math.round(pts * 0.4);

      socket.emit('chat:message', { type: 'correct', text: `Bravo ! Tu as trouvé "${room.currentWord}" ! +${pts} pts` });
      socket.to(roomId).emit('chat:message', { type: 'system', text: `${player.name} a trouvé le mot ! 🎉` });

      broadcastRoom(roomId);

      // Reveal a letter as hint for remaining players
      const notRevealed = room.currentWord.split('').map((_, i) => i).filter(i => room.currentWord[i] !== ' ');
      if (notRevealed.length > 0) {
        const reveal = notRevealed[Math.floor(Math.random() * notRevealed.length)];
        room.players.forEach(p => {
          if (!room.correctGuessers.includes(p.id) && p.id !== drawer?.id) {
            io.to(p.id).emit('hint:update', { hint: buildHint(room.currentWord, room.correctGuessers.map(() => reveal)), length: room.currentWord.length });
          }
        });
      }

      // End round if everyone guessed
      const nonDrawers = room.players.filter(p => p.id !== drawer?.id);
      if (room.correctGuessers.length >= nonDrawers.length) {
        endRound(roomId, true);
      }
    } else {
      // Show guess in chat (partially masked if very close)
      io.to(roomId).emit('chat:message', {
        type: 'guess',
        name: player.name,
        text: text.trim().slice(0, 60),
      });
    }
  });

  socket.on('chat:message', ({ roomId, text }) => {
    const room = rooms[roomId];
    if (!room) return;
    const player = room.players.find(p => p.id === socket.id);
    if (!player) return;
    io.to(roomId).emit('chat:message', {
      type: 'msg',
      name: player.name,
      text: text.trim().slice(0, 200),
    });
  });

  // ── Identity / social ──────────────────────────────────────────────────
  socket.on('user:register', ({ pseudo, tag, gender }) => {
    if (!tag || !pseudo) return;
    connectedUsers.set(tag, { socketId: socket.id, pseudo, gender, tag });
    socket.data.userTag = tag;
    broadcastPresence();
  });

  socket.on('user:invite', ({ targetTag, roomId, gameName, inviterPseudo, inviterTag }) => {
    const target = connectedUsers.get(targetTag);
    if (target) {
      io.to(target.socketId).emit('user:invited', { roomId, gameName, inviterPseudo, inviterTag });
    }
  });

  socket.on('disconnect', () => {
    if (socket.data.userTag) {
      connectedUsers.delete(socket.data.userTag);
      broadcastPresence();
    }
    if (!currentRoom || !rooms[currentRoom]) return;
    const room = rooms[currentRoom];
    const idx = room.players.findIndex(p => p.id === socket.id);
    if (idx === -1) return;

    const name = room.players[idx].name;
    room.players.splice(idx, 1);

    io.to(currentRoom).emit('chat:message', { type: 'system', text: `${name} a quitté la salle.` });

    if (room.players.length === 0) {
      clearInterval(room.timer);
      delete rooms[currentRoom];
      return;
    }

    // If drawer left during drawing, end round
    if (room.state === 'drawing' || room.state === 'choosing') {
      const drawer = room.players[room.currentDrawerIndex];
      if (!drawer || drawer.id === socket.id) {
        endRound(currentRoom, false);
      }
    }

    if (room.currentDrawerIndex >= room.players.length) {
      room.currentDrawerIndex = 0;
    }

    broadcastRoom(currentRoom);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// ─── QUI SAIT ? (Quiz) ───────────────────────────────────────────────────
// ═══════════════════════════════════════════════════════════════════════════

const QUIZ_QUESTIONS = [
  // Histoire
  { q: "En quelle année a eu lieu la Révolution française ?", choices: ["1789","1776","1804","1815"], answer: 0, cat: "Histoire" },
  { q: "Qui était le premier président de la Ve République française ?", choices: ["Georges Pompidou","Charles de Gaulle","François Mitterrand","Valéry Giscard d'Estaing"], answer: 1, cat: "Histoire" },
  { q: "En quelle année Napoléon Bonaparte a-t-il été exilé à Sainte-Hélène ?", choices: ["1812","1814","1815","1821"], answer: 2, cat: "Histoire" },
  { q: "Quel pays a remporté la Seconde Guerre mondiale côté Alliés en Europe (capitulation nazie) ?", choices: ["États-Unis","URSS","France","Royaume-Uni"], answer: 1, cat: "Histoire" },
  { q: "En quelle année le mur de Berlin est-il tombé ?", choices: ["1987","1989","1991","1993"], answer: 1, cat: "Histoire" },
  { q: "Quel empire était gouverné par Jules César ?", choices: ["Empire grec","Empire ottoman","Empire romain","Empire byzantin"], answer: 2, cat: "Histoire" },
  { q: "Qui a découvert l'Amérique en 1492 ?", choices: ["Vasco de Gama","Amerigo Vespucci","Christophe Colomb","Ferdinand Magellan"], answer: 2, cat: "Histoire" },
  { q: "Quelle reine d'Égypte était célèbre pour sa beauté et son pouvoir ?", choices: ["Néfertiti","Cléopâtre","Hatchepsout","Isis"], answer: 1, cat: "Histoire" },
  { q: "En quelle année a commencé la Première Guerre mondiale ?", choices: ["1910","1912","1914","1916"], answer: 2, cat: "Histoire" },
  { q: "Quel traité a mis fin à la Première Guerre mondiale ?", choices: ["Traité de Paris","Traité de Versailles","Traité de Westphalie","Traité de Vienne"], answer: 1, cat: "Histoire" },
  // Science
  { q: "Quelle est la formule chimique de l'eau ?", choices: ["CO2","H2O","O2","NaCl"], answer: 1, cat: "Science" },
  { q: "Combien de chromosomes possède un être humain normal ?", choices: ["23","44","46","48"], answer: 2, cat: "Science" },
  { q: "Qui a découvert la pénicilline ?", choices: ["Marie Curie","Louis Pasteur","Alexander Fleming","Albert Einstein"], answer: 2, cat: "Science" },
  { q: "Quelle planète est la plus grande du système solaire ?", choices: ["Saturne","Uranus","Neptune","Jupiter"], answer: 3, cat: "Science" },
  { q: "À quelle vitesse la lumière voyage-t-elle dans le vide (km/s) ?", choices: ["200 000","300 000","400 000","150 000"], answer: 1, cat: "Science" },
  { q: "Quel est le symbole chimique de l'or ?", choices: ["Or","Go","Au","Ag"], answer: 2, cat: "Science" },
  { q: "Combien d'os le corps humain adulte possède-t-il ?", choices: ["186","196","206","216"], answer: 2, cat: "Science" },
  { q: "Qui a formulé la théorie de la relativité générale ?", choices: ["Isaac Newton","Niels Bohr","Nikola Tesla","Albert Einstein"], answer: 3, cat: "Science" },
  { q: "Quel gaz les plantes absorbent-elles lors de la photosynthèse ?", choices: ["Oxygène","Azote","Dioxyde de carbone","Hydrogène"], answer: 2, cat: "Science" },
  { q: "Quelle est la distance moyenne entre la Terre et le Soleil ?", choices: ["100 millions km","150 millions km","200 millions km","250 millions km"], answer: 1, cat: "Science" },
  // Géographie
  { q: "Quelle est la capitale de l'Australie ?", choices: ["Sydney","Melbourne","Brisbane","Canberra"], answer: 3, cat: "Géographie" },
  { q: "Quel est le plus long fleuve du monde ?", choices: ["Amazone","Nil","Mississippi","Yangtsé"], answer: 1, cat: "Géographie" },
  { q: "Dans quel pays se trouve le mont Everest ?", choices: ["Inde","Tibet/Népal","Chine","Bhoutan"], answer: 1, cat: "Géographie" },
  { q: "Quelle est la capitale du Brésil ?", choices: ["São Paulo","Rio de Janeiro","Brasília","Salvador"], answer: 2, cat: "Géographie" },
  { q: "Quel est le plus grand pays du monde en superficie ?", choices: ["Canada","États-Unis","Chine","Russie"], answer: 3, cat: "Géographie" },
  { q: "Quel océan est le plus grand ?", choices: ["Atlantique","Indien","Arctique","Pacifique"], answer: 3, cat: "Géographie" },
  { q: "Combien de pays composent l'Union européenne (2024) ?", choices: ["25","27","28","30"], answer: 1, cat: "Géographie" },
  { q: "Dans quel pays se trouve le désert du Sahara (la majeure partie) ?", choices: ["Égypte","Algérie","Libye","Mali"], answer: 1, cat: "Géographie" },
  { q: "Quelle est la capitale du Japon ?", choices: ["Osaka","Kyoto","Hiroshima","Tokyo"], answer: 3, cat: "Géographie" },
  { q: "Quel est le plus petit pays du monde ?", choices: ["Monaco","Saint-Marin","Liechtenstein","Vatican"], answer: 3, cat: "Géographie" },
  // Sport
  { q: "Combien de joueurs composent une équipe de football ?", choices: ["9","10","11","12"], answer: 2, cat: "Sport" },
  { q: "Dans quel sport utilise-t-on un volant (shuttlecock) ?", choices: ["Tennis","Badminton","Squash","Padel"], answer: 1, cat: "Sport" },
  { q: "Quelle ville a accueilli les Jeux olympiques d'été de 2024 ?", choices: ["Los Angeles","Tokyo","Paris","Londres"], answer: 2, cat: "Sport" },
  { q: "Qui détient le record du monde du 100m (Usain Bolt) ?", choices: ["9.58s","9.69s","9.72s","9.81s"], answer: 0, cat: "Sport" },
  { q: "Combien de Grand Chelem a remporté Rafael Nadal ?", choices: ["20","21","22","23"], answer: 2, cat: "Sport" },
  { q: "Quel pays a remporté le plus de Coupes du monde de football ?", choices: ["Allemagne","Argentine","Italie","Brésil"], answer: 3, cat: "Sport" },
  { q: "Dans quel sport parle-t-on de 'smash' ?", choices: ["Football","Volleyball","Basketball","Rugby"], answer: 1, cat: "Sport" },
  { q: "Combien de sets faut-il gagner pour remporter Wimbledon (hommes) ?", choices: ["2","3","4","5"], answer: 1, cat: "Sport" },
  { q: "Quelle équipe a remporté la Ligue des Champions 2022 ?", choices: ["Liverpool","Manchester City","Real Madrid","Bayern Munich"], answer: 2, cat: "Sport" },
  { q: "En quelle année Michael Jordan a-t-il remporté son premier titre NBA ?", choices: ["1989","1990","1991","1992"], answer: 2, cat: "Sport" },
  // Cinéma
  { q: "Quel film a remporté le plus d'Oscars (11) à égalité ?", choices: ["Titanic","Ben-Hur","Seigneur des Anneaux: Retour du Roi","Les deux premiers"], answer: 3, cat: "Cinéma" },
  { q: "Qui réalise la saga Star Wars originale ?", choices: ["Steven Spielberg","James Cameron","George Lucas","Ridley Scott"], answer: 2, cat: "Cinéma" },
  { q: "Dans quel film voit-on la phrase 'Je suis ton père' ?", choices: ["Star Wars IV","Star Wars V","Star Wars VI","Star Wars III"], answer: 1, cat: "Cinéma" },
  { q: "Quel acteur joue Tony Stark dans les films Marvel ?", choices: ["Chris Evans","Chris Hemsworth","Robert Downey Jr.","Mark Ruffalo"], answer: 2, cat: "Cinéma" },
  { q: "Qui a réalisé le film 'Inception' ?", choices: ["James Cameron","Ridley Scott","Christopher Nolan","David Fincher"], answer: 2, cat: "Cinéma" },
  { q: "Dans quel film Jack Nicholson dit-il 'Here's Johnny!' ?", choices: ["Le Parrain","Batman","The Shining","A Few Good Men"], answer: 2, cat: "Cinéma" },
  { q: "Quel film Pixar parle d'un poisson perdu nommé Nemo ?", choices: ["Rebelle","Cars","Trouver Nemo","Ratatouille"], answer: 2, cat: "Cinéma" },
  { q: "Qui compose la musique de la plupart des films de Steven Spielberg ?", choices: ["Hans Zimmer","John Williams","Danny Elfman","Ennio Morricone"], answer: 1, cat: "Cinéma" },
  // Musique
  { q: "Quel groupe a enregistré 'Bohemian Rhapsody' ?", choices: ["The Beatles","Led Zeppelin","Queen","The Rolling Stones"], answer: 2, cat: "Musique" },
  { q: "Combien d'octaves couvre la voix de Freddie Mercury ?", choices: ["3","4","5","6"], answer: 1, cat: "Musique" },
  { q: "Quel artiste a vendu le plus d'albums dans l'histoire ?", choices: ["Elvis Presley","Michael Jackson","The Beatles","Madonna"], answer: 2, cat: "Musique" },
  { q: "Dans quelle ville est né Mozart ?", choices: ["Vienne","Munich","Salzbourg","Prague"], answer: 2, cat: "Musique" },
  { q: "Quel instrument Jimi Hendrix jouait-il principalement ?", choices: ["Basse","Batterie","Guitare","Piano"], answer: 2, cat: "Musique" },
  { q: "Quel est le vrai nom de Lady Gaga ?", choices: ["Stefani Joanne Angelina Germanotta","Robyn Rihanna Fenty","Destiny Hope Cyrus","Alecia Beth Moore"], answer: 0, cat: "Musique" },
  // Culture générale
  { q: "Combien de couleurs compte l'arc-en-ciel ?", choices: ["5","6","7","8"], answer: 2, cat: "Culture générale" },
  { q: "Qui a écrit 'Les Misérables' ?", choices: ["Émile Zola","Victor Hugo","Gustave Flaubert","Alexandre Dumas"], answer: 1, cat: "Culture générale" },
  { q: "Quelle est la langue la plus parlée au monde ?", choices: ["Anglais","Espagnol","Hindi","Mandarin"], answer: 3, cat: "Culture générale" },
  { q: "Combien de faces possède un cube ?", choices: ["4","5","6","8"], answer: 2, cat: "Culture générale" },
  { q: "Quel est le symbole monétaire de l'euro ?", choices: ["£","$","€","¥"], answer: 2, cat: "Culture générale" },
  { q: "Quel animal est le symbole de la paix ?", choices: ["Colombe","Aigle","Hibou","Dauphin"], answer: 0, cat: "Culture générale" },
  { q: "Combien de secondes y a-t-il dans une heure ?", choices: ["600","3600","6000","36000"], answer: 1, cat: "Culture générale" },
  { q: "Quelle est la couleur obtenue en mélangeant bleu et jaune ?", choices: ["Orange","Violet","Vert","Marron"], answer: 2, cat: "Culture générale" },
];

const quizRooms = {};

function createQuizRoom(roomId) {
  return {
    id: roomId,
    players: [],
    state: 'lobby',
    questions: [],
    currentQ: 0,
    timer: null,
    answers: {},
    startTime: 0,
  };
}

function getQuizRoom(roomId) {
  if (!quizRooms[roomId]) quizRooms[roomId] = createQuizRoom(roomId);
  return quizRooms[roomId];
}

function shuffleArray(arr) {
  return [...arr].sort(() => Math.random() - 0.5);
}

function startQuizQuestion(roomId) {
  const room = quizRooms[roomId];
  if (!room) return;

  const q = room.questions[room.currentQ];
  room.answers = {};
  room.startTime = Date.now();

  io.to(roomId).emit('quiz:question', {
    index: room.currentQ,
    total: room.questions.length,
    question: q.q,
    choices: q.choices,
    category: q.cat,
    timeLeft: 15,
  });

  clearTimeout(room.timer);
  room.timer = setTimeout(() => revealQuizQuestion(roomId), 15000);
}

function revealQuizQuestion(roomId) {
  const room = quizRooms[roomId];
  if (!room) return;
  clearTimeout(room.timer);

  const q = room.questions[room.currentQ];

  const playerAnswers = room.players.map(p => ({
    id: p.id,
    name: p.name,
    answer: room.answers[p.id] !== undefined ? room.answers[p.id] : null,
    correct: room.answers[p.id] === q.answer,
  }));

  io.to(roomId).emit('quiz:reveal', {
    correctIndex: q.answer,
    correctText: q.choices[q.answer],
    playerAnswers,
    players: room.players,
    isLast: room.currentQ >= room.questions.length - 1,
  });

  room.timer = setTimeout(() => {
    room.currentQ++;
    if (room.currentQ >= room.questions.length) {
      endQuizGame(roomId);
    } else {
      startQuizQuestion(roomId);
    }
  }, 4000);
}

function endQuizGame(roomId) {
  const room = quizRooms[roomId];
  if (!room) return;
  clearTimeout(room.timer);
  room.state = 'lobby';

  const sorted = [...room.players].sort((a, b) => b.score - a.score);
  io.to(roomId).emit('quiz:end', { players: sorted });

  setTimeout(() => {
    if (quizRooms[roomId]) {
      quizRooms[roomId].state = 'lobby';
      quizRooms[roomId].players.forEach(p => p.score = 0);
      io.to(roomId).emit('quiz:update', { players: quizRooms[roomId].players, state: 'lobby' });
    }
  }, 20000);
}

// ═══════════════════════════════════════════════════════════════════════════
// ─── BOMBE À MOTS ─────────────────────────────────────────────────────────
// ═══════════════════════════════════════════════════════════════════════════

const BOMB_CATEGORIES = {
  "Animaux": ["chien","chat","lion","tigre","éléphant","girafe","zèbre","rhinocéros","hippopotame","crocodile","serpent","aigle","dauphin","baleine","requin","perroquet","singe","gorille","chimpanzé","renard","loup","ours","panda","koala","kangourou","chameau","dromadaire","autruche","flamant","pingouin","phoque","morse","loutre","castor","lapin","cochon","vache","cheval","âne","mouton","chèvre","poule","coq","canard","oie","dindon","caille","faisan","bison","cerf","sanglier"],
  "Pays": ["France","Allemagne","Espagne","Italie","Portugal","Belgique","Suisse","Autriche","Pologne","Russie","Chine","Japon","Inde","Brésil","Argentine","Mexique","Canada","États-Unis","Australie","Maroc","Algérie","Tunisie","Égypte","Sénégal","Nigeria","Kenya","Afrique du Sud","Turquie","Iran","Irak","Arabie Saoudite","Israël","Grèce","Roumanie","Hongrie","Tchéquie","Suède","Norvège","Danemark","Finlande","Pays-Bas","Irlande","Écosse","Ukraine","Serbie","Croatie","Pérou","Colombie","Chili","Venezuela"],
  "Sports": ["football","tennis","basketball","volleyball","rugby","natation","cyclisme","athlétisme","boxe","judo","karaté","escrime","aviron","voile","ski","snowboard","patinage","biathlon","bobsleigh","luge","handball","baseball","golf","polo","cricket","badminton","squash","ping-pong","pétanque","bowling","tir à l'arc","équitation","haltérophilie","lutte","triathlon","marathon","sprint","saut en hauteur","perche","javeline","disque","marteau","pentathlon","décathlon","plongeon","water-polo","surf","skate","escalade","parachutisme"],
  "Fruits & Légumes": ["pomme","poire","banane","orange","citron","fraise","framboise","myrtille","cerise","raisin","pastèque","melon","ananas","mangue","kiwi","papaye","avocat","figue","datte","prune","abricot","pêche","nectarine","grenade","litchi","carotte","tomate","poivron","courgette","aubergine","brocoli","chou-fleur","épinards","laitue","concombre","cornichon","radis","betterave","poireau","oignon","ail","pomme de terre","patate douce","artichaut","asperge","haricot vert","petit pois","maïs","champignon","roquette"],
  "Prénoms": ["Marie","Jean","Pierre","Paul","Jacques","Henri","Louis","Charles","François","Philippe","Nicolas","Matthieu","Lucas","Thomas","Hugo","Léo","Nathan","Maxime","Antoine","Julien","Clément","Romain","Alexis","Baptiste","Guillaume","Alexandre","Christophe","Stéphane","Olivier","Laurent","Sophie","Julie","Camille","Émilie","Manon","Emma","Léa","Clara","Chloé","Alice","Inès","Lucie","Sarah","Anaïs","Pauline","Amélie","Marine","Céline","Isabelle","Nathalie"],
  "Capitales": ["Paris","Londres","Berlin","Madrid","Rome","Lisbonne","Bruxelles","Berne","Vienne","Varsovie","Moscou","Pékin","Tokyo","New Delhi","Brasília","Buenos Aires","Mexico","Ottawa","Canberra","Rabat","Alger","Tunis","Le Caire","Dakar","Abuja","Nairobi","Pretoria","Ankara","Téhéran","Bagdad","Riyad","Jérusalem","Athènes","Bucarest","Budapest","Prague","Stockholm","Oslo","Copenhague","Helsinki","Amsterdam","Dublin","Édimbourg","Kiev","Belgrade","Zagreb","Lima","Bogota","Santiago","Caracas"],
  "Films": ["Titanic","Avatar","Inception","Interstellar","Matrix","Gladiateur","Braveheart","Le Parrain","Pulp Fiction","Forrest Gump","Schindler","Casablanca","Psychose","Alien","Predator","Terminator","Robocop","Superman","Batman","Spider-Man","Avengers","Joker","Frozen","Shrek","Toy Story","Bambi","Dumbo","Pinocchio","Cendrillon","Raiponce","Mulan","Tarzan","Pocahontas","Hercule","Aladdin","Moana","Coco","Soul","Luca","Encanto","Ratatouille","Wall-E","Up","Brave","Cars","Nemo","Vice-versa","Monstres"],
  "Marques": ["Apple","Samsung","Google","Microsoft","Amazon","Meta","Tesla","Nike","Adidas","Puma","Reebok","Louis Vuitton","Chanel","Hermès","Gucci","Prada","Zara","H&M","Ikea","Lego","Sony","Nintendo","Coca-Cola","Pepsi","McDonald's","Burger King","KFC","Starbucks","Nespresso","Nutella","Danone","Nestlé","Renault","Peugeot","Citroën","Volkswagen","BMW","Mercedes","Audi","Ferrari","Lamborghini","Porsche","Toyota","Honda","Airbus","Boeing","Airbnb","Uber","Spotify","Netflix"],
};

const bombRooms = {};

function createBombRoom(roomId) {
  return {
    id: roomId,
    players: [],
    state: 'lobby',
    currentPlayerIndex: 0,
    category: null,
    usedWords: [],
    bombTimer: null,
    bombDuration: 0,
    bombStart: 0,
    round: 0,
  };
}

function getBombRoom(roomId) {
  if (!bombRooms[roomId]) bombRooms[roomId] = createBombRoom(roomId);
  return bombRooms[roomId];
}

function broadcastBombRoom(roomId) {
  const room = bombRooms[roomId];
  if (!room) return;
  const alive = room.players.filter(p => p.lives > 0);
  io.to(roomId).emit('bomb:update', {
    players: room.players,
    state: room.state,
    currentPlayerId: alive[room.currentPlayerIndex % alive.length]?.id ?? null,
    category: room.category,
    usedWords: room.usedWords,
  });
}

function startBombTurn(roomId) {
  const room = bombRooms[roomId];
  if (!room) return;

  const alive = room.players.filter(p => p.lives > 0);
  if (alive.length <= 1) {
    endBombGame(roomId);
    return;
  }

  room.bombDuration = Math.floor(Math.random() * 13000) + 8000; // 8-20s
  room.bombStart = Date.now();

  clearTimeout(room.bombTimer);
  room.bombTimer = setTimeout(() => bombExplode(roomId), room.bombDuration);

  broadcastBombRoom(roomId);
}

function bombExplode(roomId) {
  const room = bombRooms[roomId];
  if (!room) return;
  clearTimeout(room.bombTimer);

  const alive = room.players.filter(p => p.lives > 0);
  const victim = alive[room.currentPlayerIndex % alive.length];
  if (!victim) { endBombGame(roomId); return; }

  victim.lives--;

  io.to(roomId).emit('bomb:explode', {
    victimId: victim.id,
    victimName: victim.name,
    livesLeft: victim.lives,
    players: room.players,
  });

  // Pick new category
  const cats = Object.keys(BOMB_CATEGORIES);
  room.category = cats[Math.floor(Math.random() * cats.length)];
  room.usedWords = [];

  // Move to next alive player
  const newAlive = room.players.filter(p => p.lives > 0);
  if (newAlive.length <= 1) {
    setTimeout(() => endBombGame(roomId), 2000);
    return;
  }

  room.round++;
  // Advance pointer past victim
  room.currentPlayerIndex = (room.currentPlayerIndex + 1) % newAlive.length;

  setTimeout(() => startBombTurn(roomId), 2500);
}

function endBombGame(roomId) {
  const room = bombRooms[roomId];
  if (!room) return;
  clearTimeout(room.bombTimer);
  room.state = 'lobby';

  const alive = room.players.filter(p => p.lives > 0);
  const winner = alive[0] || room.players.sort((a, b) => b.lives - a.lives)[0];

  io.to(roomId).emit('bomb:end', {
    winnerId: winner?.id ?? null,
    winnerName: winner?.name ?? '?',
    players: room.players,
  });

  setTimeout(() => {
    if (bombRooms[roomId]) {
      bombRooms[roomId].state = 'lobby';
      bombRooms[roomId].players.forEach(p => p.lives = 3);
      io.to(roomId).emit('bomb:update', { players: bombRooms[roomId].players, state: 'lobby', currentPlayerId: null, category: null, usedWords: [] });
    }
  }, 15000);
}

// ═══════════════════════════════════════════════════════════════════════════
// ─── MENTEUR ! (Liar Dice) ────────────────────────────────────────────────
// ═══════════════════════════════════════════════════════════════════════════

const liarRooms = {};

function createLiarRoom(roomId) {
  return {
    id: roomId,
    players: [],
    state: 'lobby',
    currentPlayerIndex: 0,
    currentBid: null, // { count, value }
    bidderIndex: -1,
    timer: null,
    round: 0,
  };
}

function getLiarRoom(roomId) {
  if (!liarRooms[roomId]) liarRooms[roomId] = createLiarRoom(roomId);
  return liarRooms[roomId];
}

function rollDice(count) {
  return Array.from({ length: count }, () => Math.floor(Math.random() * 6) + 1);
}

function broadcastLiarRoom(roomId, revealData) {
  const room = liarRooms[roomId];
  if (!room) return;
  const activePlayers = room.players.filter(p => p.diceCount > 0);
  const current = activePlayers[room.currentPlayerIndex % Math.max(activePlayers.length, 1)];

  // Send each player their own dice, others get only count
  room.players.forEach(p => {
    const payload = {
      players: room.players.map(pl => ({
        id: pl.id,
        name: pl.name,
        diceCount: pl.diceCount,
        isOut: pl.diceCount === 0,
        dice: pl.id === p.id ? pl.dice : null,
      })),
      state: room.state,
      currentPlayerId: current?.id ?? null,
      currentBid: room.currentBid,
      myDice: p.dice,
      round: room.round,
    };
    if (revealData) payload.revealData = revealData;
    io.to(p.id).emit('liar:update', payload);
  });
}

function startLiarRound(roomId) {
  const room = liarRooms[roomId];
  if (!room) return;

  const activePlayers = room.players.filter(p => p.diceCount > 0);
  if (activePlayers.length <= 1) {
    endLiarGame(roomId);
    return;
  }

  room.round++;
  room.currentBid = null;
  room.bidderIndex = -1;

  // Roll dice for all active players
  room.players.forEach(p => {
    if (p.diceCount > 0) {
      p.dice = rollDice(p.diceCount);
    } else {
      p.dice = [];
    }
  });

  room.state = 'playing';
  broadcastLiarRoom(roomId, null);
}

function endLiarGame(roomId) {
  const room = liarRooms[roomId];
  if (!room) return;
  room.state = 'lobby';

  const active = room.players.filter(p => p.diceCount > 0);
  const winner = active[0] || room.players.sort((a, b) => b.diceCount - a.diceCount)[0];

  io.to(roomId).emit('liar:end', {
    winnerId: winner?.id ?? null,
    winnerName: winner?.name ?? '?',
    players: room.players,
  });

  setTimeout(() => {
    if (liarRooms[roomId]) {
      liarRooms[roomId].state = 'lobby';
      liarRooms[roomId].players.forEach(p => { p.diceCount = 5; p.dice = []; });
      broadcastLiarRoom(roomId, null);
    }
  }, 15000);
}

// ═══════════════════════════════════════════════════════════════════════════
// ─── SOCKET EVENTS FOR NEW GAMES ─────────────────────────────────────────
// ═══════════════════════════════════════════════════════════════════════════

io.on('connection', (socket) => {
  // ── Quiz ──────────────────────────────────────────────────────────────
  let quizRoom = null;
  let bombRoom = null;
  let liarRoom = null;

  socket.on('quiz:join', ({ roomId, name }) => {
    const room = getQuizRoom(roomId);
    if (room.state !== 'lobby') {
      socket.emit('quiz:error', { msg: 'Partie en cours, réessaie plus tard.' });
      return;
    }
    if (room.players.length >= 8) {
      socket.emit('quiz:error', { msg: 'Salle pleine (max 8 joueurs).' });
      return;
    }
    quizRoom = roomId;
    const pName = (name || '').trim().slice(0, 16) || 'Anonyme';
    room.players.push({ id: socket.id, name: pName, score: 0 });
    socket.join(roomId);
    socket.emit('quiz:joined', { roomId, playerId: socket.id });
    io.to(roomId).emit('quiz:update', { players: room.players, state: room.state });
    io.to(roomId).emit('quiz:chat', { type: 'system', text: `${pName} a rejoint !` });
  });

  socket.on('quiz:start', ({ roomId }) => {
    const room = quizRooms[roomId];
    if (!room) return;
    if (room.state !== 'lobby') return;
    if (room.players.length < 2) {
      socket.emit('quiz:error', { msg: 'Il faut au moins 2 joueurs.' });
      return;
    }
    if (room.players[0].id !== socket.id) {
      socket.emit('quiz:error', { msg: 'Seul le premier joueur peut démarrer.' });
      return;
    }
    room.players.forEach(p => p.score = 0);
    room.questions = shuffleArray(QUIZ_QUESTIONS).slice(0, 10);
    room.currentQ = 0;
    room.state = 'playing';
    io.to(roomId).emit('quiz:update', { players: room.players, state: room.state });
    startQuizQuestion(roomId);
  });

  socket.on('quiz:answer', ({ roomId, answerIndex }) => {
    const room = quizRooms[roomId];
    if (!room || room.state !== 'playing') return;
    if (room.answers[socket.id] !== undefined) return; // already answered

    const elapsed = Date.now() - room.startTime;
    const pts = Math.max(100, Math.round(1000 - (elapsed / 15000) * 900));

    const q = room.questions[room.currentQ];
    room.answers[socket.id] = answerIndex;

    if (answerIndex === q.answer) {
      const player = room.players.find(p => p.id === socket.id);
      if (player) player.score += pts;
    }

    socket.emit('quiz:answered', { pts: answerIndex === q.answer ? pts : 0, correct: answerIndex === q.answer });
    io.to(roomId).emit('quiz:update', { players: room.players, state: room.state });

    // If everyone answered, reveal early
    if (Object.keys(room.answers).length >= room.players.length) {
      clearTimeout(room.timer);
      revealQuizQuestion(roomId);
    }
  });

  socket.on('quiz:chat', ({ roomId, text }) => {
    const room = quizRooms[roomId];
    if (!room) return;
    const player = room.players.find(p => p.id === socket.id);
    if (!player) return;
    io.to(roomId).emit('quiz:chat', { type: 'msg', name: player.name, text: text.trim().slice(0, 200) });
  });

  // ── Bomb ──────────────────────────────────────────────────────────────
  socket.on('bomb:join', ({ roomId, name }) => {
    const room = getBombRoom(roomId);
    if (room.state !== 'lobby') {
      socket.emit('bomb:error', { msg: 'Partie en cours.' });
      return;
    }
    if (room.players.length >= 6) {
      socket.emit('bomb:error', { msg: 'Salle pleine (max 6 joueurs).' });
      return;
    }
    bombRoom = roomId;
    const pName = (name || '').trim().slice(0, 16) || 'Anonyme';
    room.players.push({ id: socket.id, name: pName, lives: 3 });
    socket.join(roomId);
    socket.emit('bomb:joined', { roomId, playerId: socket.id });
    broadcastBombRoom(roomId);
    io.to(roomId).emit('bomb:chat', { type: 'system', text: `${pName} a rejoint !` });
  });

  socket.on('bomb:start', ({ roomId }) => {
    const room = bombRooms[roomId];
    if (!room || room.state !== 'lobby') return;
    if (room.players.length < 2) {
      socket.emit('bomb:error', { msg: 'Il faut au moins 2 joueurs.' });
      return;
    }
    if (room.players[0].id !== socket.id) {
      socket.emit('bomb:error', { msg: 'Seul le premier joueur peut démarrer.' });
      return;
    }
    room.players.forEach(p => p.lives = 3);
    room.currentPlayerIndex = 0;
    room.round = 1;
    room.usedWords = [];
    const cats = Object.keys(BOMB_CATEGORIES);
    room.category = cats[Math.floor(Math.random() * cats.length)];
    room.state = 'playing';
    startBombTurn(roomId);
  });

  socket.on('bomb:word', ({ roomId, word }) => {
    const room = bombRooms[roomId];
    if (!room || room.state !== 'playing') return;

    const alive = room.players.filter(p => p.lives > 0);
    const currentPlayer = alive[room.currentPlayerIndex % alive.length];
    if (!currentPlayer || currentPlayer.id !== socket.id) {
      socket.emit('bomb:error', { msg: "Ce n'est pas ton tour !" });
      return;
    }

    const w = word.trim().toLowerCase();
    if (!w) return;

    if (room.usedWords.includes(w)) {
      socket.emit('bomb:error', { msg: 'Mot déjà utilisé !' });
      return;
    }

    // Accept word (trust player, just block duplicates)
    clearTimeout(room.bombTimer);
    room.usedWords.push(w);

    io.to(roomId).emit('bomb:chat', { type: 'system', text: `${currentPlayer.name} dit : "${w}" ✓ — Bombe passée !` });

    // Move to next alive player
    room.currentPlayerIndex = (room.currentPlayerIndex + 1) % alive.length;

    // Change category occasionally (every 5 words)
    if (room.usedWords.length % 5 === 0) {
      const cats = Object.keys(BOMB_CATEGORIES);
      room.category = cats[Math.floor(Math.random() * cats.length)];
      room.usedWords = [];
      io.to(roomId).emit('bomb:chat', { type: 'system', text: `Nouvelle catégorie : ${room.category} !` });
    }

    setTimeout(() => startBombTurn(roomId), 500);
  });

  socket.on('bomb:chat', ({ roomId, text }) => {
    const room = bombRooms[roomId];
    if (!room) return;
    const player = room.players.find(p => p.id === socket.id);
    if (!player) return;
    io.to(roomId).emit('bomb:chat', { type: 'msg', name: player.name, text: text.trim().slice(0, 200) });
  });

  // ── Liar Dice ─────────────────────────────────────────────────────────
  socket.on('liar:join', ({ roomId, name }) => {
    const room = getLiarRoom(roomId);
    if (room.state !== 'lobby') {
      socket.emit('liar:error', { msg: 'Partie en cours.' });
      return;
    }
    if (room.players.length >= 6) {
      socket.emit('liar:error', { msg: 'Salle pleine (max 6 joueurs).' });
      return;
    }
    liarRoom = roomId;
    const pName = (name || '').trim().slice(0, 16) || 'Anonyme';
    room.players.push({ id: socket.id, name: pName, diceCount: 5, dice: [] });
    socket.join(roomId);
    socket.emit('liar:joined', { roomId, playerId: socket.id });
    broadcastLiarRoom(roomId, null);
    io.to(roomId).emit('liar:chat', { type: 'system', text: `${pName} a rejoint !` });
  });

  socket.on('liar:start', ({ roomId }) => {
    const room = liarRooms[roomId];
    if (!room || room.state !== 'lobby') return;
    if (room.players.length < 2) {
      socket.emit('liar:error', { msg: 'Il faut au moins 2 joueurs.' });
      return;
    }
    if (room.players[0].id !== socket.id) {
      socket.emit('liar:error', { msg: 'Seul le premier joueur peut démarrer.' });
      return;
    }
    room.players.forEach(p => { p.diceCount = 5; p.dice = []; });
    room.currentPlayerIndex = 0;
    room.currentBid = null;
    room.bidderIndex = -1;
    startLiarRound(roomId);
  });

  socket.on('liar:bid', ({ roomId, count, value }) => {
    const room = liarRooms[roomId];
    if (!room || room.state !== 'playing') return;

    const activePlayers = room.players.filter(p => p.diceCount > 0);
    const current = activePlayers[room.currentPlayerIndex % activePlayers.length];
    if (!current || current.id !== socket.id) {
      socket.emit('liar:error', { msg: "Ce n'est pas ton tour !" });
      return;
    }

    // Validate bid is higher
    const c = parseInt(count), v = parseInt(value);
    if (isNaN(c) || isNaN(v) || c < 1 || v < 1 || v > 6) {
      socket.emit('liar:error', { msg: 'Mise invalide.' });
      return;
    }

    const prev = room.currentBid;
    if (prev) {
      const validHigher = c > prev.count || (c === prev.count && v > prev.value);
      if (!validHigher) {
        socket.emit('liar:error', { msg: 'Ta mise doit être plus haute que la précédente.' });
        return;
      }
    }

    room.currentBid = { count: c, value: v, bidderId: socket.id };
    room.bidderIndex = room.currentPlayerIndex;

    // Move to next active player
    room.currentPlayerIndex = (room.currentPlayerIndex + 1) % activePlayers.length;

    io.to(roomId).emit('liar:chat', { type: 'system', text: `${current.name} mise : ${c} × ${v}` });
    broadcastLiarRoom(roomId, null);
  });

  socket.on('liar:challenge', ({ roomId }) => {
    const room = liarRooms[roomId];
    if (!room || room.state !== 'playing') return;
    if (!room.currentBid) {
      socket.emit('liar:error', { msg: 'Personne n\'a encore misé !' });
      return;
    }

    const activePlayers = room.players.filter(p => p.diceCount > 0);
    const challenger = activePlayers[room.currentPlayerIndex % activePlayers.length];
    if (!challenger || challenger.id !== socket.id) {
      socket.emit('liar:error', { msg: "Ce n'est pas ton tour de contester !" });
      return;
    }

    const bid = room.currentBid;
    const bidder = room.players.find(p => p.id === bid.bidderId);

    // Count all dice with that value
    const allDice = room.players.filter(p => p.diceCount > 0).flatMap(p => p.dice);
    const actualCount = allDice.filter(d => d === bid.value).length;
    const bidCorrect = actualCount >= bid.count;

    // All dice revealed
    const revealData = {
      allPlayers: room.players.filter(p => p.diceCount > 0).map(p => ({ id: p.id, name: p.name, dice: p.dice })),
      bid,
      actualCount,
      bidCorrect,
      challengerId: challenger.id,
      challengerName: challenger.name,
      bidderId: bidder?.id,
      bidderName: bidder?.name,
    };

    if (bidCorrect) {
      // Bid was correct → challenger loses a die
      challenger.diceCount--;
      if (challenger.diceCount === 0) challenger.dice = [];
      io.to(roomId).emit('liar:chat', { type: 'system', text: `${challenger.name} conteste... La mise était juste ! ${challenger.name} perd un dé.` });
    } else {
      // Bid was wrong → bidder loses a die
      if (bidder) {
        bidder.diceCount--;
        if (bidder.diceCount === 0) bidder.dice = [];
      }
      io.to(roomId).emit('liar:chat', { type: 'system', text: `${challenger.name} conteste... Menteur ! ${bidder?.name} perd un dé.` });
    }

    io.to(roomId).emit('liar:reveal', revealData);

    // Check if anyone is out
    const stillActive = room.players.filter(p => p.diceCount > 0);
    if (stillActive.length <= 1) {
      setTimeout(() => endLiarGame(roomId), 3000);
      return;
    }

    // New round starts with loser going first
    const loser = bidCorrect ? challenger : bidder;
    const newActive = room.players.filter(p => p.diceCount > 0);
    const loserIdx = newActive.findIndex(p => p.id === loser?.id);
    room.currentPlayerIndex = loserIdx >= 0 ? loserIdx : 0;

    room.currentBid = null;
    room.bidderIndex = -1;

    setTimeout(() => startLiarRound(roomId), 3500);
  });

  socket.on('liar:chat', ({ roomId, text }) => {
    const room = liarRooms[roomId];
    if (!room) return;
    const player = room.players.find(p => p.id === socket.id);
    if (!player) return;
    io.to(roomId).emit('liar:chat', { type: 'msg', name: player.name, text: text.trim().slice(0, 200) });
  });

  // ── Disconnect cleanup for new games ──────────────────────────────────
  socket.on('disconnect', () => {
    if (quizRoom && quizRooms[quizRoom]) {
      const room = quizRooms[quizRoom];
      const idx = room.players.findIndex(p => p.id === socket.id);
      if (idx !== -1) {
        const name = room.players[idx].name;
        room.players.splice(idx, 1);
        io.to(quizRoom).emit('quiz:chat', { type: 'system', text: `${name} a quitté.` });
        if (room.players.length === 0) {
          clearTimeout(room.timer);
          delete quizRooms[quizRoom];
        } else {
          io.to(quizRoom).emit('quiz:update', { players: room.players, state: room.state });
        }
      }
    }

    if (bombRoom && bombRooms[bombRoom]) {
      const room = bombRooms[bombRoom];
      const idx = room.players.findIndex(p => p.id === socket.id);
      if (idx !== -1) {
        const name = room.players[idx].name;
        room.players.splice(idx, 1);
        io.to(bombRoom).emit('bomb:chat', { type: 'system', text: `${name} a quitté.` });
        if (room.players.length === 0) {
          clearTimeout(room.bombTimer);
          delete bombRooms[bombRoom];
        } else {
          const alive = room.players.filter(p => p.lives > 0);
          if (alive.length <= 1 && room.state === 'playing') {
            clearTimeout(room.bombTimer);
            endBombGame(bombRoom);
          } else {
            broadcastBombRoom(bombRoom);
          }
        }
      }
    }

    if (liarRoom && liarRooms[liarRoom]) {
      const room = liarRooms[liarRoom];
      const idx = room.players.findIndex(p => p.id === socket.id);
      if (idx !== -1) {
        const name = room.players[idx].name;
        room.players.splice(idx, 1);
        io.to(liarRoom).emit('liar:chat', { type: 'system', text: `${name} a quitté.` });
        if (room.players.length === 0) {
          delete liarRooms[liarRoom];
        } else {
          const active = room.players.filter(p => p.diceCount > 0);
          if (active.length <= 1 && room.state === 'playing') {
            endLiarGame(liarRoom);
          } else {
            if (room.currentPlayerIndex >= active.length) room.currentPlayerIndex = 0;
            broadcastLiarRoom(liarRoom, null);
          }
        }
      }
    }
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// ─── UNO ──────────────────────────────────────────────────────────────────
// ═══════════════════════════════════════════════════════════════════════════

const unoRooms = {};

const UNO_COLORS = ['rouge', 'bleu', 'vert', 'jaune'];

function createUnoDeck() {
  const deck = [];
  UNO_COLORS.forEach(color => {
    deck.push({ color, value: '0', type: 'number' });
    for (let n = 1; n <= 9; n++) {
      deck.push({ color, value: String(n), type: 'number' });
      deck.push({ color, value: String(n), type: 'number' });
    }
    ['skip', 'reverse', 'draw2'].forEach(a => {
      deck.push({ color, value: a, type: 'action' });
      deck.push({ color, value: a, type: 'action' });
    });
  });
  for (let i = 0; i < 4; i++) {
    deck.push({ color: 'wild', value: 'wild',  type: 'wild'  });
    deck.push({ color: 'wild', value: 'wild4', type: 'wild4' });
  }
  return deck;
}

function unoShuffle(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function createUnoRoom(roomId) {
  return {
    id: roomId,
    players: [],         // { id, name, hand: [], saidUno: false }
    state: 'lobby',      // lobby | playing | gameEnd
    deck: [],
    discard: [],
    currentPlayerIndex: 0,
    direction: 1,        // 1 = clockwise, -1 = counter-clockwise
    currentColor: null,
    pendingDraw: 0,      // stacked draw2 / wild4 penalties
    timer: null,
  };
}

function getUnoRoom(roomId) {
  if (!unoRooms[roomId]) unoRooms[roomId] = createUnoRoom(roomId);
  return unoRooms[roomId];
}

function unoTopCard(room) {
  return room.discard[room.discard.length - 1] || null;
}

function unoDrawCard(room) {
  if (room.deck.length === 0) {
    // Reshuffle discard (keep top)
    const top = room.discard.pop();
    room.deck = unoShuffle(room.discard);
    room.discard = top ? [top] : [];
  }
  return room.deck.pop() || null;
}

function unoDealCards(room, count) {
  const cards = [];
  for (let i = 0; i < count; i++) {
    const c = unoDrawCard(room);
    if (c) cards.push(c);
  }
  return cards;
}

function broadcastUnoRoom(roomId) {
  const room = unoRooms[roomId];
  if (!room) return;
  const current = room.players[room.currentPlayerIndex];
  const top = unoTopCard(room);

  room.players.forEach(p => {
    io.to(p.id).emit('uno:update', {
      state: room.state,
      players: room.players.map(pl => ({
        id: pl.id,
        name: pl.name,
        cardCount: pl.hand.length,
        saidUno: pl.saidUno,
        isOut: pl.hand.length === 0,
      })),
      myHand: p.hand,
      topCard: top,
      currentColor: room.currentColor,
      currentPlayerId: current?.id ?? null,
      direction: room.direction,
      pendingDraw: room.pendingDraw,
      deckCount: room.deck.length,
    });
  });
}

function unoCanPlay(card, top, currentColor, pendingDraw) {
  if (pendingDraw > 0) {
    // Only draw2 on draw2, wild4 on anything
    if (top && top.value === 'draw2') return card.value === 'draw2' || card.type === 'wild4';
    if (top && top.value === 'wild4') return card.type === 'wild4';
    return false;
  }
  if (card.type === 'wild' || card.type === 'wild4') return true;
  if (card.color === currentColor) return true;
  if (top && card.value === top.value) return true;
  return false;
}

function unoNextPlayerIndex(room) {
  const n = room.players.filter(p => p.hand.length > 0).length;
  if (n === 0) return room.currentPlayerIndex;
  let idx = room.currentPlayerIndex;
  let steps = 0;
  do {
    idx = ((idx + room.direction) + room.players.length) % room.players.length;
    steps++;
  } while (room.players[idx].hand.length === 0 && steps < room.players.length);
  return idx;
}

function startUnoGame(roomId) {
  const room = unoRooms[roomId];
  if (!room) return;

  room.deck = unoShuffle(createUnoDeck());
  room.discard = [];
  room.direction = 1;
  room.currentPlayerIndex = 0;
  room.pendingDraw = 0;
  room.state = 'playing';

  // Deal 7 cards
  room.players.forEach(p => {
    p.hand = unoDealCards(room, 7);
    p.saidUno = false;
  });

  // Flip first card (must be a number to start)
  let startCard;
  do { startCard = unoDrawCard(room); } while (startCard && startCard.type !== 'number');
  if (startCard) {
    room.discard.push(startCard);
    room.currentColor = startCard.color;
  }

  broadcastUnoRoom(roomId);
  io.to(roomId).emit('uno:chat', { type: 'system', text: '🃏 La partie commence ! Bonne chance !' });
}

function endUnoGame(roomId, winner) {
  const room = unoRooms[roomId];
  if (!room) return;
  room.state = 'gameEnd';

  io.to(roomId).emit('uno:end', {
    winnerId: winner.id,
    winnerName: winner.name,
    players: room.players.map(p => ({ id: p.id, name: p.name, cardCount: p.hand.length })),
  });

  setTimeout(() => {
    if (unoRooms[roomId]) {
      unoRooms[roomId].state = 'lobby';
      unoRooms[roomId].players.forEach(p => { p.hand = []; p.saidUno = false; });
      broadcastUnoRoom(roomId);
    }
  }, 15000);
}

io.on('connection', (socket) => {
  let unoRoom = null;

  socket.on('uno:join', ({ roomId, name }) => {
    const room = getUnoRoom(roomId);
    if (room.state !== 'lobby') { socket.emit('uno:error', { msg: 'Partie en cours.' }); return; }
    if (room.players.length >= 10) { socket.emit('uno:error', { msg: 'Salle pleine (max 10).' }); return; }
    unoRoom = roomId;
    const pName = (name || '').trim().slice(0, 16) || 'Anonyme';
    room.players.push({ id: socket.id, name: pName, hand: [], saidUno: false });
    socket.join(roomId);
    socket.emit('uno:joined', { roomId, playerId: socket.id });
    broadcastUnoRoom(roomId);
    io.to(roomId).emit('uno:chat', { type: 'system', text: `${pName} a rejoint !` });
  });

  socket.on('uno:start', ({ roomId }) => {
    const room = unoRooms[roomId];
    if (!room || room.state !== 'lobby') return;
    if (room.players.length < 2) { socket.emit('uno:error', { msg: 'Il faut au moins 2 joueurs.' }); return; }
    if (room.players[0].id !== socket.id) { socket.emit('uno:error', { msg: 'Seul le premier joueur peut démarrer.' }); return; }
    startUnoGame(roomId);
  });

  socket.on('uno:play', ({ roomId, cardIndex, chosenColor }) => {
    const room = unoRooms[roomId];
    if (!room || room.state !== 'playing') return;

    const current = room.players[room.currentPlayerIndex];
    if (!current || current.id !== socket.id) {
      socket.emit('uno:error', { msg: "Ce n'est pas ton tour !" }); return;
    }

    const card = current.hand[cardIndex];
    if (!card) { socket.emit('uno:error', { msg: 'Carte invalide.' }); return; }

    const top = unoTopCard(room);
    if (!unoCanPlay(card, top, room.currentColor, room.pendingDraw)) {
      socket.emit('uno:error', { msg: 'Tu ne peux pas jouer cette carte !' }); return;
    }

    // Play the card
    current.hand.splice(cardIndex, 1);
    current.saidUno = false;
    room.discard.push(card);

    // Wild color
    if (card.type === 'wild' || card.type === 'wild4') {
      if (UNO_COLORS.includes(chosenColor)) room.currentColor = chosenColor;
      else room.currentColor = UNO_COLORS[Math.floor(Math.random() * 4)];
    } else {
      room.currentColor = card.color;
    }

    io.to(roomId).emit('uno:chat', { type: 'system', text: `${current.name} joue ${card.value} ${card.color !== 'wild' ? card.color : room.currentColor}` });

    // Win check
    if (current.hand.length === 0) {
      endUnoGame(roomId, current);
      return;
    }

    // UNO warning
    if (current.hand.length === 1) {
      io.to(roomId).emit('uno:chat', { type: 'system', text: `⚠️ ${current.name} n'a plus qu'une carte !` });
    }

    // Apply card effects
    let skip = false;
    if (card.value === 'skip') {
      skip = true;
    } else if (card.value === 'reverse') {
      room.direction *= -1;
      if (room.players.filter(p => p.hand.length > 0).length === 2) skip = true;
    } else if (card.value === 'draw2') {
      room.pendingDraw += 2;
      skip = true;
    } else if (card.value === 'wild4') {
      room.pendingDraw += 4;
      skip = true;
    } else {
      room.pendingDraw = 0;
    }

    // Advance turn
    room.currentPlayerIndex = unoNextPlayerIndex(room);
    if (skip) room.currentPlayerIndex = unoNextPlayerIndex(room);

    broadcastUnoRoom(roomId);
  });

  socket.on('uno:draw', ({ roomId }) => {
    const room = unoRooms[roomId];
    if (!room || room.state !== 'playing') return;

    const current = room.players[room.currentPlayerIndex];
    if (!current || current.id !== socket.id) {
      socket.emit('uno:error', { msg: "Ce n'est pas ton tour !" }); return;
    }

    const drawCount = room.pendingDraw > 0 ? room.pendingDraw : 1;
    room.pendingDraw = 0;

    const drawn = unoDealCards(room, drawCount);
    current.hand.push(...drawn);
    current.saidUno = false;

    io.to(roomId).emit('uno:chat', { type: 'system', text: `${current.name} pioche ${drawCount} carte${drawCount > 1 ? 's' : ''}.` });

    room.currentPlayerIndex = unoNextPlayerIndex(room);
    broadcastUnoRoom(roomId);
  });

  socket.on('uno:uno', ({ roomId }) => {
    const room = unoRooms[roomId];
    if (!room || room.state !== 'playing') return;
    const player = room.players.find(p => p.id === socket.id);
    if (!player) return;

    if (player.hand.length === 1) {
      player.saidUno = true;
      io.to(roomId).emit('uno:chat', { type: 'system', text: `🃏 ${player.name} crie UNO !` });
      broadcastUnoRoom(roomId);
    } else if (player.hand.length > 1) {
      // Caught bluffing — no penalty in this implementation
    }
  });

  socket.on('uno:callout', ({ roomId, targetId }) => {
    // Call out a player who forgot to say UNO
    const room = unoRooms[roomId];
    if (!room || room.state !== 'playing') return;
    const target = room.players.find(p => p.id === targetId);
    if (!target || target.hand.length !== 1 || target.saidUno) return;

    const drawn = unoDealCards(room, 2);
    target.hand.push(...drawn);
    io.to(roomId).emit('uno:chat', { type: 'system', text: `😅 ${target.name} a oublié de dire UNO ! +2 cartes !` });
    broadcastUnoRoom(roomId);
  });

  socket.on('uno:chat', ({ roomId, text }) => {
    const room = unoRooms[roomId];
    if (!room) return;
    const player = room.players.find(p => p.id === socket.id);
    if (!player) return;
    io.to(roomId).emit('uno:chat', { type: 'msg', name: player.name, text: text.trim().slice(0, 200) });
  });

  socket.on('disconnect', () => {
    if (unoRoom && unoRooms[unoRoom]) {
      const room = unoRooms[unoRoom];
      const idx = room.players.findIndex(p => p.id === socket.id);
      if (idx !== -1) {
        const name = room.players[idx].name;
        room.players.splice(idx, 1);
        io.to(unoRoom).emit('uno:chat', { type: 'system', text: `${name} a quitté.` });
        if (room.players.length === 0) {
          delete unoRooms[unoRoom];
        } else {
          if (room.currentPlayerIndex >= room.players.length) room.currentPlayerIndex = 0;
          const active = room.players.filter(p => p.hand.length > 0);
          if (active.length <= 1 && room.state === 'playing') {
            if (active[0]) endUnoGame(unoRoom, active[0]);
          } else {
            broadcastUnoRoom(unoRoom);
          }
        }
      }
    }
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`PixelParty running on http://localhost:${PORT}`));
