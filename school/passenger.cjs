'use strict';

// Phusion Passenger loads the startup module rather than executing
// src/server.js as the Node.js CLI entry point.
// Explicitly call listen() here so Passenger can attach its socket.
import('./src/server.js').then(({createApp}) => {
  const password=process.env.ADMIN_PASSWORD||'';
  const secret=process.env.SESSION_SECRET||'';
  if(password.length<12||secret.length<32){
    throw Error('Missing initial credentials in .env: run npm22 run setup');
  }
  const server=createApp();
  server.listen(Number(process.env.PORT||3000),process.env.HOST||'127.0.0.1');
}).catch(error=>{
  console.error('School app startup failed:',error);
  process.exitCode=1;
});
