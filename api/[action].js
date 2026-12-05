import { createChatServer } from '../src/server.js';

const app = createChatServer({ hosted: true, root: process.cwd() });

export default function handler(request, response) {
  app.emit('request', request, response);
}
