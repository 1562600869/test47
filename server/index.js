const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const cors = require('cors');

const app = express();
app.use(cors());

const server = http.createServer(app);
const io = new Server(server, {
  cors: {
    origin: ["http://localhost:5173", "http://localhost:5174"],
    methods: ["GET", "POST"]
  }
});

const rooms = new Map();

function generateRoomId() {
  return Math.floor(100000 + Math.random() * 900000).toString();
}

io.on('connection', (socket) => {
  console.log('用户连接:', socket.id);

  socket.on('create-room', () => {
    let roomId;
    do {
      roomId = generateRoomId();
    } while (rooms.has(roomId));
    
    rooms.set(roomId, {
      host: socket.id,
      users: [socket.id]
    });
    
    socket.join(roomId);
    socket.emit('room-created', { roomId });
    console.log('房间创建:', roomId, '房主:', socket.id);
  });

  socket.on('join-room', ({ roomId }) => {
    const room = rooms.get(roomId);
    
    if (!room) {
      socket.emit('room-not-found', { roomId });
      return;
    }
    
    if (room.users.length >= 2) {
      socket.emit('room-full', { roomId });
      return;
    }
    
    room.users.push(socket.id);
    socket.join(roomId);
    
    socket.emit('room-joined', { 
      roomId, 
      isInitiator: room.users.length === 1 
    });
    
    if (room.users.length === 2) {
      const otherUser = room.users.find(id => id !== socket.id);
      socket.to(otherUser).emit('user-joined', { userId: socket.id });
      console.log('用户加入房间:', roomId, '用户:', socket.id);
    }
  });

  socket.on('offer', ({ roomId, offer, targetId }) => {
    socket.to(targetId).emit('offer', { 
      offer, 
      from: socket.id 
    });
  });

  socket.on('answer', ({ roomId, answer, targetId }) => {
    socket.to(targetId).emit('answer', { 
      answer, 
      from: socket.id 
    });
  });

  socket.on('ice-candidate', ({ roomId, candidate, targetId }) => {
    socket.to(targetId).emit('ice-candidate', { 
      candidate, 
      from: socket.id 
    });
  });

  socket.on('leave-room', ({ roomId }) => {
    handleLeaveRoom(socket, roomId);
  });

  socket.on('disconnect', () => {
    console.log('用户断开连接:', socket.id);
    
    for (const [roomId, room] of rooms.entries()) {
      if (room.users.includes(socket.id)) {
        handleLeaveRoom(socket, roomId);
        break;
      }
    }
  });
});

function handleLeaveRoom(socket, roomId) {
  const room = rooms.get(roomId);
  if (!room) return;
  
  const index = room.users.indexOf(socket.id);
  if (index > -1) {
    room.users.splice(index, 1);
  }
  
  socket.leave(roomId);
  
  const remainingUser = room.users[0];
  if (remainingUser) {
    socket.to(remainingUser).emit('user-left', { userId: socket.id });
  }
  
  if (room.users.length === 0) {
    rooms.delete(roomId);
    console.log('房间已删除:', roomId);
  }
  
  console.log('用户离开房间:', roomId, '用户:', socket.id);
}

const PORT = process.env.PORT || 3001;
server.listen(PORT, () => {
  console.log(`信令服务器运行在端口 ${PORT}`);
});
