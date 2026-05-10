import React, { useState, useEffect, useRef, useCallback } from 'react';
import { io, Socket } from 'socket.io-client';
import { ChatMessage, ConnectionQuality, CallStatus } from './types';

const ICE_SERVERS = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
  ],
};

const App: React.FC = () => {
  const [socket, setSocket] = useState<Socket | null>(null);
  const [roomId, setRoomId] = useState<string>('');
  const [joinRoomId, setJoinRoomId] = useState<string>('');
  const [isInRoom, setIsInRoom] = useState<boolean>(false);
  const [error, setError] = useState<string>('');
  const [callStatus, setCallStatus] = useState<CallStatus>('idle');
  
  const [isMuted, setIsMuted] = useState<boolean>(false);
  const [isCameraOff, setIsCameraOff] = useState<boolean>(false);
  const [isScreenSharing, setIsScreenSharing] = useState<boolean>(false);
  
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [chatInput, setChatInput] = useState<string>('');
  
  const [connectionQuality, setConnectionQuality] = useState<ConnectionQuality>({
    signalStrength: 0,
    packetLoss: 0,
    latency: 0,
  });
  const [showCallEndedModal, setShowCallEndedModal] = useState<boolean>(false);
  
  const localVideoRef = useRef<HTMLVideoElement>(null);
  const remoteVideoRef = useRef<HTMLVideoElement>(null);
  const localStreamRef = useRef<MediaStream | null>(null);
  const screenStreamRef = useRef<MediaStream | null>(null);
  const peerConnectionRef = useRef<RTCPeerConnection | null>(null);
  const dataChannelRef = useRef<RTCDataChannel | null>(null);
  const remoteUserIdRef = useRef<string | null>(null);
  const isInitiatorRef = useRef<boolean>(false);
  const statsIntervalRef = useRef<number | null>(null);
  const chatMessagesEndRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const newSocket = io('http://localhost:3001');
    setSocket(newSocket);

    newSocket.on('connect', () => {
      console.log('连接到信令服务器:', newSocket.id);
    });

    newSocket.on('room-created', ({ roomId }: { roomId: string }) => {
      setRoomId(roomId);
      setIsInRoom(true);
      isInitiatorRef.current = true;
      setCallStatus('waiting');
      setError('');
    });

    newSocket.on('room-joined', ({ roomId, isInitiator }: { roomId: string; isInitiator: boolean }) => {
      setRoomId(roomId);
      setIsInRoom(true);
      isInitiatorRef.current = isInitiator;
      setCallStatus('waiting');
      setError('');
    });

    newSocket.on('room-not-found', ({ roomId }: { roomId: string }) => {
      setError(`房间 ${roomId} 不存在`);
    });

    newSocket.on('room-full', ({ roomId }: { roomId: string }) => {
      setError(`房间 ${roomId} 已满`);
    });

    newSocket.on('user-joined', async ({ userId }: { userId: string }) => {
      console.log('用户加入:', userId);
      remoteUserIdRef.current = userId;
      isInitiatorRef.current = true;
      await startCall();
    });

    newSocket.on('offer', async ({ offer, from }: { offer: RTCSessionDescriptionInit; from: string }) => {
      console.log('收到 offer');
      remoteUserIdRef.current = from;
      await handleOffer(offer);
    });

    newSocket.on('answer', async ({ answer }: { answer: RTCSessionDescriptionInit }) => {
      console.log('收到 answer');
      await handleAnswer(answer);
    });

    newSocket.on('ice-candidate', async ({ candidate }: { candidate: RTCIceCandidateInit }) => {
      console.log('收到 ICE candidate');
      await handleIceCandidate(candidate);
    });

    newSocket.on('user-left', () => {
      console.log('对方离开');
      handleCallEnded();
    });

    newSocket.on('disconnect', () => {
      console.log('与信令服务器断开连接');
    });

    return () => {
      newSocket.disconnect();
    };
  }, []);

  useEffect(() => {
    if (chatMessagesEndRef.current) {
      chatMessagesEndRef.current.scrollIntoView({ behavior: 'smooth' });
    }
  }, [messages]);

  const setupPeerConnection = useCallback(async () => {
    const pc = new RTCPeerConnection(ICE_SERVERS);
    peerConnectionRef.current = pc;

    if (localStreamRef.current) {
      localStreamRef.current.getTracks().forEach(track => {
        pc.addTrack(track, localStreamRef.current!);
      });
    }

    pc.onicecandidate = (event) => {
      if (event.candidate && socket && remoteUserIdRef.current) {
        socket.emit('ice-candidate', {
          roomId,
          candidate: event.candidate,
          targetId: remoteUserIdRef.current,
        });
      }
    };

    pc.ontrack = (event) => {
      const [stream] = event.streams;
      if (remoteVideoRef.current) {
        remoteVideoRef.current.srcObject = stream;
      }
    };

    pc.onconnectionstatechange = () => {
      const state = pc.connectionState;
      if (state === 'connecting') {
        setCallStatus('connecting');
      } else if (state === 'connected') {
        setCallStatus('connected');
        startStatsMonitoring();
      } else if (state === 'disconnected' || state === 'failed') {
        handleCallEnded();
      }
    };

    pc.oniceconnectionstatechange = () => {
      const state = pc.iceConnectionState;
      if (state === 'connected' || state === 'completed') {
        setCallStatus('connected');
      }
    };

    if (isInitiatorRef.current) {
      setupDataChannel();
    } else {
      pc.ondatachannel = (event) => {
        setupDataChannel(event.channel);
      };
    }
  }, [socket, roomId]);

  const setupDataChannel = (channel?: RTCDataChannel) => {
    const dc = channel || peerConnectionRef.current!.createDataChannel('chat');
    dataChannelRef.current = dc;

    dc.onopen = () => {
      console.log('DataChannel 打开');
    };

    dc.onmessage = (event) => {
      const messageData = JSON.parse(event.data);
      const newMessage: ChatMessage = {
        id: Date.now().toString(),
        text: messageData.text,
        sender: 'other',
        timestamp: new Date(),
      };
      setMessages(prev => [...prev, newMessage]);
    };

    dc.onclose = () => {
      console.log('DataChannel 关闭');
    };
  };

  const getLocalStream = useCallback(async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: true,
        audio: true,
      });
      localStreamRef.current = stream;
      if (localVideoRef.current) {
        localVideoRef.current.srcObject = stream;
      }
      return stream;
    } catch (error) {
      console.error('获取媒体设备失败:', error);
      setError('无法访问摄像头和麦克风，请检查权限设置');
      throw error;
    }
  }, []);

  const startCall = useCallback(async () => {
    await getLocalStream();
    await setupPeerConnection();

    if (isInitiatorRef.current && peerConnectionRef.current) {
      const offer = await peerConnectionRef.current.createOffer();
      await peerConnectionRef.current.setLocalDescription(offer);

      if (socket && remoteUserIdRef.current) {
        socket.emit('offer', {
          roomId,
          offer,
          targetId: remoteUserIdRef.current,
        });
      }
    }
  }, [getLocalStream, setupPeerConnection, socket, roomId]);

  const handleOffer = useCallback(async (offer: RTCSessionDescriptionInit) => {
    await getLocalStream();
    await setupPeerConnection();

    if (peerConnectionRef.current) {
      await peerConnectionRef.current.setRemoteDescription(offer);
      const answer = await peerConnectionRef.current.createAnswer();
      await peerConnectionRef.current.setLocalDescription(answer);

      if (socket && remoteUserIdRef.current) {
        socket.emit('answer', {
          roomId,
          answer,
          targetId: remoteUserIdRef.current,
        });
      }
    }
  }, [getLocalStream, setupPeerConnection, socket, roomId]);

  const handleAnswer = useCallback(async (answer: RTCSessionDescriptionInit) => {
    if (peerConnectionRef.current) {
      await peerConnectionRef.current.setRemoteDescription(answer);
    }
  }, []);

  const handleIceCandidate = useCallback(async (candidate: RTCIceCandidateInit) => {
    if (peerConnectionRef.current) {
      try {
        await peerConnectionRef.current.addIceCandidate(candidate);
      } catch (error) {
        console.error('添加 ICE candidate 失败:', error);
      }
    }
  }, []);

  const startStatsMonitoring = useCallback(() => {
    if (statsIntervalRef.current) {
      clearInterval(statsIntervalRef.current);
    }

    statsIntervalRef.current = window.setInterval(async () => {
      if (peerConnectionRef.current) {
        try {
          const stats = await peerConnectionRef.current.getStats();
          let packetLoss = 0;
          let latency = 0;
          let signalStrength = 0;

          stats.forEach((report) => {
            if (report.type === 'inbound-rtp' && report.kind === 'video') {
              const lost = report.packetsLost || 0;
              const received = report.packetsReceived || 0;
              const total = lost + received;
              packetLoss = total > 0 ? (lost / total) * 100 : 0;

              if (report.jitter) {
                latency = report.jitter * 1000;
              }
            }
          });

          if (packetLoss < 1) {
            signalStrength = 5;
          } else if (packetLoss < 3) {
            signalStrength = 4;
          } else if (packetLoss < 5) {
            signalStrength = 3;
          } else if (packetLoss < 10) {
            signalStrength = 2;
          } else {
            signalStrength = 1;
          }

          setConnectionQuality({
            signalStrength,
            packetLoss,
            latency,
          });
        } catch (error) {
          console.error('获取 stats 失败:', error);
        }
      }
    }, 1000);
  }, []);

  const handleCallEnded = useCallback(() => {
    setCallStatus('disconnected');
    setShowCallEndedModal(true);

    if (statsIntervalRef.current) {
      clearInterval(statsIntervalRef.current);
      statsIntervalRef.current = null;
    }

    if (dataChannelRef.current) {
      dataChannelRef.current.close();
      dataChannelRef.current = null;
    }

    if (peerConnectionRef.current) {
      peerConnectionRef.current.close();
      peerConnectionRef.current = null;
    }
  }, []);

  const createRoom = () => {
    if (socket) {
      socket.emit('create-room');
    }
  };

  const joinRoom = () => {
    if (socket && joinRoomId.trim().length === 6 && /^\d{6}$/.test(joinRoomId.trim())) {
      socket.emit('join-room', { roomId: joinRoomId.trim() });
    } else {
      setError('请输入有效的6位数字房间号');
    }
  };

  const toggleMute = () => {
    if (localStreamRef.current) {
      const audioTracks = localStreamRef.current.getAudioTracks();
      audioTracks.forEach(track => {
        track.enabled = !track.enabled;
      });
      setIsMuted(prev => !prev);
    }
  };

  const toggleCamera = () => {
    if (localStreamRef.current) {
      const videoTracks = localStreamRef.current.getVideoTracks();
      videoTracks.forEach(track => {
        track.enabled = !track.enabled;
      });
      setIsCameraOff(prev => !prev);
    }
  };

  const toggleScreenShare = async () => {
    try {
      if (isScreenSharing) {
        if (screenStreamRef.current) {
          screenStreamRef.current.getTracks().forEach(track => track.stop());
          screenStreamRef.current = null;
        }

        if (peerConnectionRef.current && localStreamRef.current) {
          const sender = peerConnectionRef.current.getSenders().find(s => 
            s.track?.kind === 'video'
          );
          if (sender) {
            const videoTrack = localStreamRef.current.getVideoTracks()[0];
            if (videoTrack) {
              sender.replaceTrack(videoTrack);
            }
          }
        }

        if (localVideoRef.current && localStreamRef.current) {
          localVideoRef.current.srcObject = localStreamRef.current;
        }

        setIsScreenSharing(false);
      } else {
        const screenStream = await navigator.mediaDevices.getDisplayMedia({
          video: true,
        });
        screenStreamRef.current = screenStream;

        if (peerConnectionRef.current) {
          const sender = peerConnectionRef.current.getSenders().find(s => 
            s.track?.kind === 'video'
          );
          if (sender) {
            const screenTrack = screenStream.getVideoTracks()[0];
            sender.replaceTrack(screenTrack);
          }
        }

        if (localVideoRef.current) {
          localVideoRef.current.srcObject = screenStream;
        }

        screenStream.getVideoTracks()[0].onended = () => {
          toggleScreenShare();
        };

        setIsScreenSharing(true);
      }
    } catch (error) {
      console.error('屏幕共享失败:', error);
    }
  };

  const sendMessage = () => {
    if (chatInput.trim() && dataChannelRef.current && dataChannelRef.current.readyState === 'open') {
      const messageData = { text: chatInput.trim() };
      dataChannelRef.current.send(JSON.stringify(messageData));

      const newMessage: ChatMessage = {
        id: Date.now().toString(),
        text: chatInput.trim(),
        sender: 'me',
        timestamp: new Date(),
      };
      setMessages(prev => [...prev, newMessage]);
      setChatInput('');
    }
  };

  const hangUp = () => {
    if (socket && roomId) {
      socket.emit('leave-room', { roomId });
    }

    handleCallEnded();

    if (localStreamRef.current) {
      localStreamRef.current.getTracks().forEach(track => track.stop());
      localStreamRef.current = null;
    }

    if (screenStreamRef.current) {
      screenStreamRef.current.getTracks().forEach(track => track.stop());
      screenStreamRef.current = null;
    }

    setIsInRoom(false);
    setRoomId('');
    setCallStatus('idle');
    setMessages([]);
    setShowCallEndedModal(false);
    remoteUserIdRef.current = null;
  };

  const renderSignalBars = () => {
    const { signalStrength } = connectionQuality;
    return (
      <div className="signal-strength">
        {[1, 2, 3, 4, 5].map((bar) => (
          <div
            key={bar}
            className={`signal-bar ${
              bar <= signalStrength
                ? bar <= 2
                  ? 'weak'
                  : bar <= 3
                  ? 'medium'
                  : 'active'
                : ''
            }`}
            style={{ height: `${bar * 4}px` }}
          />
        ))}
      </div>
    );
  };

  if (!isInRoom) {
    return (
      <div className="app">
        <div className="lobby">
          <h1>WebRTC 视频通话</h1>
          <div className="lobby-actions">
            <button onClick={createRoom}>创建房间</button>
            <div style={{ textAlign: 'center', color: '#888' }}>或</div>
            <input
              type="text"
              placeholder="输入6位房间号"
              value={joinRoomId}
              onChange={(e) => {
                const value = e.target.value.replace(/\D/g, '').slice(0, 6);
                setJoinRoomId(value);
                setError('');
              }}
              maxLength={6}
            />
            <button onClick={joinRoom} disabled={joinRoomId.length !== 6}>
              加入房间
            </button>
            {error && <div className="error-message">{error}</div>}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="app">
      <div className="room-page">
        <div className="room-header">
          <div className="room-info">
            <h2>房间</h2>
            <span className="room-id">{roomId}</span>
          </div>
          <div className="connection-status">
            {callStatus === 'connected' && renderSignalBars()}
            <span>
              {callStatus === 'waiting' && '等待对方加入...'}
              {callStatus === 'connecting' && '连接中...'}
              {callStatus === 'connected' && '已连接'}
              {callStatus === 'disconnected' && '已断开'}
            </span>
          </div>
        </div>

        <div className="main-content">
          <div className="video-container">
            {callStatus === 'waiting' ? (
              <div className="waiting-message">等待对方加入房间...</div>
            ) : (
              <video
                ref={remoteVideoRef}
                className="remote-video"
                autoPlay
                playsInline
              />
            )}

            <div className="local-video-container">
              <video
                ref={localVideoRef}
                className="local-video"
                autoPlay
                playsInline
                muted
              />
            </div>
          </div>

          <div className="chat-panel">
            <div className="chat-header">文字聊天</div>
            <div className="chat-messages">
              {messages.map((msg) => (
                <div key={msg.id} className={`chat-message ${msg.sender}`}>
                  <div>{msg.text}</div>
                  <div className="chat-timestamp">
                    {msg.timestamp.toLocaleTimeString()}
                  </div>
                </div>
              ))}
              <div ref={chatMessagesEndRef} />
            </div>
            <div className="chat-input">
              <input
                type="text"
                placeholder="输入消息..."
                value={chatInput}
                onChange={(e) => setChatInput(e.target.value)}
                onKeyPress={(e) => e.key === 'Enter' && sendMessage()}
                disabled={callStatus !== 'connected'}
              />
              <button
                onClick={sendMessage}
                disabled={!chatInput.trim() || callStatus !== 'connected'}
              >
                发送
              </button>
            </div>
          </div>
        </div>

        <div className="controls">
          <button
            className={`control-btn audio ${isMuted ? 'muted' : ''}`}
            onClick={toggleMute}
            title={isMuted ? '取消静音' : '静音'}
          >
            {isMuted ? '🔇' : '🎙️'}
          </button>
          <button
            className={`control-btn video ${isCameraOff ? 'off' : ''}`}
            onClick={toggleCamera}
            title={isCameraOff ? '开启摄像头' : '关闭摄像头'}
          >
            {isCameraOff ? '📷' : '🎥'}
          </button>
          <button
            className={`control-btn screen ${isScreenSharing ? 'active' : ''}`}
            onClick={toggleScreenShare}
            disabled={callStatus !== 'connected'}
            title={isScreenSharing ? '停止共享' : '共享屏幕'}
          >
            {isScreenSharing ? '🖥️' : '📺'}
          </button>
          <button
            className="control-btn hangup"
            onClick={hangUp}
            title="挂断"
          >
            📞
          </button>
        </div>
      </div>

      {showCallEndedModal && (
        <div className="modal-overlay">
          <div className="modal">
            <h2>通话已结束</h2>
            <p>对方已离开房间</p>
            <button onClick={hangUp}>返回大厅</button>
          </div>
        </div>
      )}
    </div>
  );
};

export default App;
