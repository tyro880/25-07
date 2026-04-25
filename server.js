const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');
const { v4: uuidv4 } = require('uuid');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: {
    origin: "*",
    methods: ["GET", "POST"]
  }
});

app.use(express.static(path.join(__dirname, 'public')));
app.use(express.json());

const rooms = new Map();
const permanentRooms = new Map();
const ROOM_TIMEOUT = 30 * 60 * 1000;

function generateRoomCode() {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  let code = '';
  for (let i = 0; i < 6; i++) {
    code += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return code;
}

function getOrCreateRoom(roomId) {
  if (!rooms.has(roomId)) {
    rooms.set(roomId, {
      id: roomId,
      users: new Map(),
      canvasState: [],
      chatHistory: [],
      lastActivity: Date.now(),
      isPermanent: false,
      permanentId: null,
      colorIndex: 0
    });
  }
  return rooms.get(roomId);
}

function cleanupEmptyRooms() {
  const now = Date.now();
  for (const [roomId, room] of rooms) {
    if (room.users.size === 0 && !room.isPermanent) {
      if (now - room.lastActivity > ROOM_TIMEOUT) {
        rooms.delete(roomId);
        console.log(`Room ${roomId} cleaned up due to inactivity`);
      }
    }
  }
}

setInterval(cleanupEmptyRooms, 60 * 1000);

const userColors = [
  '#FF6B6B', '#4ECDC4', '#45B7D1', '#96CEB4', '#FFEAA7',
  '#DDA0DD', '#98D8C8', '#F7DC6F', '#BB8FCE', '#85C1E9'
];

let colorIndex = 0;
function getNextColor() {
  const color = userColors[colorIndex];
  colorIndex = (colorIndex + 1) % userColors.length;
  return color;
}

io.on('connection', (socket) => {
  console.log('New connection:', socket.id);
  
  let currentRoomId = null;
  let currentUsername = null;
  let currentUserColor = null;

  socket.on('create_room', (data) => {
    const roomId = generateRoomCode();
    const room = getOrCreateRoom(roomId);
    
    currentRoomId = roomId;
    currentUsername = data.username || 'Guest';
    currentUserColor = userColors[room.colorIndex];
    room.colorIndex = (room.colorIndex + 1) % userColors.length;
    
    socket.join(roomId);
    room.users.set(socket.id, {
      id: socket.id,
      username: currentUsername,
      color: currentUserColor,
      cursorX: 0,
      cursorY: 0
    });
    room.lastActivity = Date.now();
    
    socket.emit('room_created', {
      roomId,
      userId: socket.id,
      username: currentUsername,
      color: currentUserColor,
      canvasState: room.canvasState,
      chatHistory: room.chatHistory,
      users: Array.from(room.users.values())
    });
    
    socket.to(roomId).emit('user_joined', {
      id: socket.id,
      username: currentUsername,
      color: currentUserColor
    });
  });

  socket.on('join_room', (data) => {
    const roomId = data.roomId.toUpperCase();
    const room = rooms.get(roomId) || permanentRooms.get(roomId);
    
    if (!room) {
      socket.emit('room_not_found', { message: 'Room not found' });
      return;
    }
    
    currentRoomId = roomId;
    currentUsername = data.username || 'Guest';
    currentUserColor = userColors[room.colorIndex];
    room.colorIndex = (room.colorIndex + 1) % userColors.length;
    
    socket.join(roomId);
    room.users.set(socket.id, {
      id: socket.id,
      username: currentUsername,
      color: currentUserColor,
      cursorX: 0,
      cursorY: 0
    });
    room.lastActivity = Date.now();
    
    socket.emit('room_joined', {
      roomId,
      userId: socket.id,
      username: currentUsername,
      color: currentUserColor,
      canvasState: room.canvasState,
      chatHistory: room.chatHistory,
      users: Array.from(room.users.values())
    });
    
    socket.to(roomId).emit('user_joined', {
      id: socket.id,
      username: currentUsername,
      color: currentUserColor
    });
  });

  socket.on('draw', (data) => {
    if (!currentRoomId) return;
    const room = rooms.get(currentRoomId) || permanentRooms.get(currentRoomId);
    if (!room) return;
    
    room.lastActivity = Date.now();
    socket.to(currentRoomId).emit('draw', {
      ...data,
      userId: socket.id
    });
  });

  socket.on('draw_complete', (data) => {
    if (!currentRoomId) return;
    const room = rooms.get(currentRoomId) || permanentRooms.get(currentRoomId);
    if (!room) return;
    
    room.lastActivity = Date.now();
    room.canvasState.push(data.element);
    
    socket.to(currentRoomId).emit('draw_complete', {
      ...data,
      userId: socket.id
    });
  });

  socket.on('cursor_move', (data) => {
    if (!currentRoomId) return;
    const room = rooms.get(currentRoomId) || permanentRooms.get(currentRoomId);
    if (!room) return;
    
    const user = room.users.get(socket.id);
    if (user) {
      user.cursorX = data.x;
      user.cursorY = data.y;
    }
    
    socket.to(currentRoomId).emit('cursor_move', {
      userId: socket.id,
      x: data.x,
      y: data.y
    });
  });

  socket.on('send_message', (data) => {
    if (!currentRoomId) return;
    const room = rooms.get(currentRoomId) || permanentRooms.get(currentRoomId);
    if (!room) return;
    
    room.lastActivity = Date.now();
    const message = {
      id: uuidv4(),
      userId: socket.id,
      username: currentUsername,
      color: currentUserColor,
      text: data.text,
      mentions: data.mentions || [],
      timestamp: Date.now()
    };
    
    room.chatHistory.push(message);
    
    socket.emit('message_received', message);
    socket.to(currentRoomId).emit('message_received', message);
    
    if (data.mentions && data.mentions.length > 0) {
      for (const [userId, user] of room.users) {
        if (data.mentions.includes(user.username)) {
          io.to(userId).emit('mentioned', {
            from: currentUsername,
            message: data.text
          });
        }
      }
    }
  });

  socket.on('undo', (data) => {
    if (!currentRoomId) return;
    const room = rooms.get(currentRoomId) || permanentRooms.get(currentRoomId);
    if (!room) return;
    
    room.lastActivity = Date.now();
    if (room.canvasState.length > 0) {
      const element = room.canvasState.pop();
      socket.to(currentRoomId).emit('undo', { userId: socket.id, elementId: element.id });
      socket.emit('undo_confirmed', { elementId: element.id });
    }
  });

  socket.on('clear_canvas', () => {
    if (!currentRoomId) return;
    const room = rooms.get(currentRoomId) || permanentRooms.get(currentRoomId);
    if (!room) return;
    
    room.lastActivity = Date.now();
    room.canvasState = [];
    socket.to(currentRoomId).emit('clear_canvas', { userId: socket.id });
  });

  socket.on('save_room', (callback) => {
    if (!currentRoomId) {
      if (callback) callback({ success: false, message: 'No active room' });
      return;
    }
    
    const room = rooms.get(currentRoomId);
    if (!room) {
      if (callback) callback({ success: false, message: 'Room not found' });
      return;
    }
    
    const permanentId = generateRoomCode();
    permanentRooms.set(permanentId, {
      ...room,
      id: permanentId,
      isPermanent: true,
      permanentId: permanentId
    });
    
    if (callback) callback({
      success: true,
      permanentLink: `/room/${permanentId}`
    });
  });

  socket.on('disconnect', () => {
    if (!currentRoomId) return;
    
    const room = rooms.get(currentRoomId) || permanentRooms.get(currentRoomId);
    if (!room) return;
    
    room.users.delete(socket.id);
    room.lastActivity = Date.now();
    
    socket.to(currentRoomId).emit('user_left', {
      id: socket.id,
      username: currentUsername
    });
  });
});

app.get('/api/room/:roomId', (req, res) => {
  const roomId = req.params.roomId.toUpperCase();
  const room = rooms.get(roomId) || permanentRooms.get(roomId);
  
  if (!room) {
    return res.json({ exists: false });
  }
  
  res.json({
    exists: true,
    userCount: room.users.size,
    isPermanent: room.isPermanent
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`Server running on http://localhost:${PORT}`);
});
