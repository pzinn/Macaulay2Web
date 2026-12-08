"use strict;";

import { Client, IClients, getNewId } from "./client";
import { socketChatAction, systemChat } from "./chat";
import { Instance, InstanceManager } from "./instance";
import { AddressInfo } from "net";
import { downloadFromInstance } from "./fileDownload";
import { deleteFromInstance } from "./fileDelete";
import { uploadToInstance } from "./fileUpload";
import { webAppTags, completionProtocol } from "../common/tags";
import { logger } from "./logger";
import { Socket, Server } from "socket.io";
import { consumeCompletionOutput } from "./completionOutput";
import {
  extractTutorialArchive,
  isPathInside,
  sanitizeTutorialFileName,
} from "./tutorialArchive";
import { describeMathProgramExit } from "./mathProgramExit";
import { UnusedContainerReaper } from "./unusedContainerReaper";
import { performance } from "perf_hooks";
import {
  OutputLimitReason,
  appendBoundedOutputHistory,
  beginOutputShutdown,
  chargeOutput,
  resetOutputForInput,
  resetOutputForProcess,
} from "./outputProtection";

import Cookie = require("cookie");

import express = require("express");
const app = express();
import http = require("http");
import https = require("https");
import fs = require("fs");
import multer = require("multer");
import url = require("url");
const { exec } = require("child_process");
const upload = multer({
  dest: "/tmp/",
  preservePath: true,
  limits: { fieldSize: 1000, fields: 10, fileSize: 1024 * 1024, files: 100 },
});
import ssh2 = require("ssh2");

//import socketio = require("socket.io");
let io: Server;

import path = require("path");
let getClientId;
let serverConfig;
let options;
const staticFolder = path.join(__dirname, "../../public/");
const tutorialsFolder = path.join(staticFolder, "tutorials");

const sshCredentials = function (instance: Instance): ssh2.ConnectConfig {
  if (instance)
    return {
      host: instance.host,
      port: instance.port,
      username: instance.username,
      privateKey: fs.readFileSync(instance.sshKey),
    };
};

const clients: IClients = {};

let instanceManager: InstanceManager;

const disconnectSocket = function (socket: Socket): void {
  try {
    socket.disconnect();
  } catch (error) {
    logger.error("Failed to disconnect socket: " + error);
  }
};

const deleteClientData = function (client: Client): void {
  try {
    logger.info("Sending disconnect", client);
    clients[client.id].sockets.forEach(disconnectSocket);
  } catch (error) {
    logger.error("Socket seems already dead: " + error, client);
  }
  delete clients[client.id];
};

const safeEmit = function (target: Socket | Server, type: string, data): void {
  try {
    target.emit(type, data);
  } catch (error) {
    logger.error("Error while executing SocketIO emit of type " + type);
  }
};

const shortSocketPayload = function (type: string, data): string {
  if (typeof data === "string") return short(data);
  if (type === "completion-response" && data && typeof data === "object") {
    const completions = Array.isArray(data.completions)
      ? data.completions
      : null;
    return `id=${data.id} completions=${
      completions ? completions.length : data.completions
    }`;
  }
  try {
    return short(JSON.stringify(data));
  } catch {
    return short(String(data));
  }
};

const emitViaClientSockets = function (client: Client, type: string, data) {
  if (type !== "output") {
    const s = shortSocketPayload(type, data);
    logger.info("Sending " + type + ": " + s, client);
  }
  client.sockets.forEach((socket) => safeEmit(socket, type, data));
};

const outputLogInterval = 5000;

const flushOutputLog = function (client: Client): void {
  if (!client.outputLogChunks || client.outputLogStartedAt === null) return;
  const elapsed = Math.max(0, Date.now() - client.outputLogStartedAt);
  logger.info(
    "Output summary: " +
      client.outputLogBytes +
      " bytes in " +
      client.outputLogChunks +
      " chunks over " +
      elapsed +
      " ms",
    client
  );
  client.outputLogBytes = 0;
  client.outputLogChunks = 0;
  client.outputLogStartedAt = null;
};

const recordOutputLog = function (client: Client, byteLength: number): void {
  const now = Date.now();
  if (client.outputLogStartedAt === null) client.outputLogStartedAt = now;
  client.outputLogBytes += byteLength;
  client.outputLogChunks++;
  if (now - client.outputLogStartedAt >= outputLogInterval)
    flushOutputLog(client);
};

const emitViaOtherClientSockets = function (
  client: Client,
  sender: Socket,
  type: string,
  data
) {
  const s = shortSocketPayload(type, data);
  logger.info("Sending " + type + " to other sockets: " + s, client);
  client.sockets
    .filter((socket) => socket !== sender)
    .forEach((socket) => safeEmit(socket, type, data));
};

const getInstance = function (client: Client, next): void {
  if (client.instance) {
    instanceManager.checkInstance(client.instance, function (outdated) {
      if (outdated) {
        systemChat(
          client,
          "A new version of Macaulay2 is available. Type /kill in chat to upgrade."
        );
      }
    });
    next();
  } else {
    try {
      logger.info("No instance", client);
      client.channel = null;
      instanceManager.getNewInstance(client.id, function (instance: Instance) {
        client.instance = instance;
        client.instance.killNotify = killNotify(client); // what is this for???
        getInstance(client, next);
      });
    } catch (error) {
      logger.error(
        "Could not get new instance. Should not drop in here: " + error,
        client
      );
    }
  }
};

const killNotify = function (client: Client) {
  return function () {
    logger.info("getting killed", client);
    deleteClientData(client);
  };
};

const constructM2Command = function (): string {
  return (
    Object.values(serverConfig.m2Prefixes).join("") +
    " M2MODE=" +
    serverConfig.mode +
    " " +
    serverConfig.m2Command
  );
};

// Suppress "unexpected exit" notifications for channels deliberately closed by the server.
const expectedChannelCloses = new WeakSet<ssh2.ClientChannel>();

const unusedContainers = new UnusedContainerReaper((client, instance, done) => {
  if (clients[client.id]?.instance !== instance) return done();
  const channel = client.channel;
  const closeWasExpected = channel && expectedChannelCloses.has(channel);
  expectMathProgramClose(client);
  logger.info(
    "Archiving unused container after disconnect: " + instance.containerName,
    client
  );
  instanceManager.removeInstanceFromId(client.id, function (error) {
    if (error) {
      if (channel && !closeWasExpected) expectedChannelCloses.delete(channel);
      logger.warn(
        "Could not reclaim unused container " + instance.containerName + ": " + error,
        client
      );
    } else {
      logger.info("Reclaimed unused container: " + instance.containerName, client);
    }
    done(error);
  });
});

const markContainerUsed = (client: Client) => unusedContainers.useContainer(client);
const beginContainerRead = (client: Client) => unusedContainers.beginRead(client);

const expectMathProgramClose = function (client: Client) {
  if (client.channel) expectedChannelCloses.add(client.channel);
};

const notifyExpectedMathProgramStop = function (
  client: Client,
  userMessage: string
) {
  expectMathProgramClose(client);
  sendDataToClient(client)(
    webAppTags.Html +
      '<div class="M2Error">' +
      userMessage +
      "</div>" +
      webAppTags.End +
      webAppTags.CellEnd +
      webAppTags.CellEnd
  );
};

function notifyMathProgramExit(
  client: Client,
  channel: ssh2.ClientChannel,
  exitCode: number | null,
  exitSignal: string | null
) {
  flushOutputLog(client);
  if (client.channel === channel) client.channel = null;
  if (expectedChannelCloses.has(channel)) return;
  const exit = describeMathProgramExit(exitCode, exitSignal);
  if (exit.normal) {
    logger.info("MathProgram exited normally with exit code 0", client);
    return;
  }
  logger.warn("MathProgram exited unexpectedly with " + exit.detail, client);
  sendDataToClient(client)(
    webAppTags.Html +
      '<div class="M2Error">' +
      exit.userMessage +
      "</div>" +
      webAppTags.End +
      webAppTags.CellEnd +
      webAppTags.CellEnd
  );
}

const spawnMathProgram = function (client: Client, next) {
  logger.info("Spawning new MathProgram process", client);
  const connection: ssh2.Client = new ssh2.Client();
  connection.on("error", function (err) {
    logger.error(
      "Error when connecting. " + err + "; Retrying with new instance",
      client
    );
    connection.end(); // we don't want more errors produced
    next(false);
  });
  connection
    .on("ready", function () {
      connection.exec(
        constructM2Command(),
        { pty: { term: "dumb" } },
        function (err, channel: ssh2.ClientChannel) {
          if (err) {
            logger.error(
              "Error when executing M2. " +
                err +
                "; Retrying with new instance",
              client
            );
            return next(false);
          }
          let exitCode: number | null = null;
          let exitSignal: string | null = null;
          let channelClosed = false;
          const handleChannelClose = function () {
            if (channelClosed) return;
            channelClosed = true;
            notifyMathProgramExit(client, channel, exitCode, exitSignal);
            connection.end();
          };
          channel.on("exit", function (code, signal) {
            exitCode = typeof code === "number" ? code : null;
            exitSignal = typeof signal === "string" ? signal : null;
          });
          channel.on("close", function (code, signal) {
            if (typeof code === "number") {
              exitCode = code;
              exitSignal = null;
            }
            if (typeof signal === "string") exitSignal = signal;
            handleChannelClose();
          });
          attachChannelToClient(client, channel);
          next(true);
        }
      );
    })
    .connect(sshCredentials(client.instance));
};

const addNewSocket = function (client: Client, socket: Socket) {
  logger.info("Adding new socket", client);
  client.sockets.push(socket);
  unusedContainers.connected(client);
};

const socketDisconnectAction = function (socket: Socket, client: Client) {
  return function () {
    logger.info("Removing socket", client);
    const index = client.sockets.indexOf(socket);
    if (index >= 0) {
      client.sockets.splice(index, 1);
      unusedContainers.disconnected(client);
    }
  };
};

const socketErrorAction = function (client: Client) {
  return function (error) {
    logger.error("Socket error: " + error, client);
    // then what???
  };
};

const retainAndEmitOutput = function (client: Client, data: string): void {
  const history = appendBoundedOutputHistory(
    client.savedOutput,
    data,
    options.perContainerResources.maxSavedOutput,
    client.savedOutputDropping,
    client.id === "public"
  );
  client.savedOutput = history.output;
  client.savedOutputDropping = history.dropping;
  emitViaClientSockets(client, "output", data);
};

const blockExcessiveOutput = function (
  client: Client,
  reason: OutputLimitReason
): void {
  if (!beginOutputShutdown(client.outputProtection)) return;
  flushOutputLog(client);

  const channel = client.channel;
  if (channel) {
    channel.removeAllListeners("data");
    channel.pause();
  }

  const message =
    reason === "input"
      ? "Output limit for one command exceeded. Killing M2."
      : "Output rate exceeded. Killing M2.";
  logger.warn(
    message +
      " Output for current input: " +
      client.outputProtection.bytesThisInput +
      " bytes.",
    client
  );
  // M2 normally closes both the active input cell and its session cell. This
  // forced shutdown must do the same before a replacement process is started.
  retainAndEmitOutput(client, webAppTags.CellEnd + webAppTags.CellEnd);
  killMathProgram(client);
  systemChat(client, message);
};

const sendDataToClient = function (client: Client) {
  return function (dataObject) {
    if (client.outputProtection.blocked) return;
    if (!client.instance) {
      logger.warn("No instance for client", client);
      return;
    }
    const data: string = dataObject.toString();
    const byteLength = Buffer.byteLength(data);
    recordOutputLog(client, byteLength);
    client.instance.lastActiveTime = Date.now();
    const limitReason = chargeOutput(
      client.outputProtection,
      byteLength,
      options.perContainerResources,
      performance.now()
    );
    if (limitReason) {
      blockExcessiveOutput(client, limitReason);
      return;
    }
    retainAndEmitOutput(client, data);
  };
};

const sendM2OutputToClient = function (client: Client) {
  const sendOutput = sendDataToClient(client);
  return function (dataObject) {
    if (client.outputProtection.blocked) return;
    client.controlOutputBuffer = consumeCompletionOutput(
      client.controlOutputBuffer,
      dataObject.toString(),
      {
        output: sendOutput,
        response: (response) =>
          emitViaClientSockets(client, "completion-response", response),
        warn: (message) => logger.warn(message, client),
      }
    );
  };
};

const clearCompletionOutputBuffer = function (client: Client) {
  if (client.controlOutputBuffer) {
    logger.warn("Clearing incomplete completion frame", client);
    client.controlOutputBuffer = "";
  }
};

const attachListenersToOutput = function (client: Client) {
  if (client.channel) {
    client.channel
      .removeAllListeners("data")
      .on("data", sendM2OutputToClient(client));
  }
};

const attachChannelToClient = function (
  client: Client,
  channel: ssh2.ClientChannel
) {
  channel.setEncoding("utf8");
  clearCompletionOutputBuffer(client);
  flushOutputLog(client);
  resetOutputForProcess(
    client.outputProtection,
    options.perContainerResources,
    performance.now()
  );
  client.channel = channel;
  attachListenersToOutput(client);
};

const killMathProgram = function (client: Client) {
  logger.info("kill MathProgram", client);
  flushOutputLog(client);
  clearCompletionOutputBuffer(client);
  if (!client.channel) return;
  expectMathProgramClose(client);
  client.channel.close();
  client.channel = null; // close() is async; mark it dead immediately so future input respawns M2.
};

const fileDownload = function (request, response, next) {
  // try to find user's id
  let id = request.query.user;
  if (!id) {
    const rawCookies = request.headers.cookie;
    if (!rawCookies) return next();
    const cookies = Cookie.parse(rawCookies);
    id = cookies[options.cookieName];
    if (!id) return next();
  }
  const client = clients[id];
  if (!client) return next();
  logger.info("File request", { id: id });
  const sourcePath = decodeURIComponent(request.path);
  downloadFromInstance(client, sourcePath, function (targetPath) {
    if (targetPath) {
      response.sendFile(staticFolder + targetPath);
    } else next();
  });
};

const unlink = function (completePath: string): void {
  fs.unlink(completePath, function (err) {
    if (err) {
      logger.warn(
        "Unable to unlink user generated file " + completePath + " : " + err
      );
    }
  });
};

const fileUpload = function (request, response) {
  if (request.body.githubUser) {
    const githubUser = (request.body.githubUser || "").trim();
    const githubProject = (request.body.githubProject || "").trim();
    const githubRef = (request.body.githubBranch || "").trim();
    if (!githubUser || !githubProject || !githubRef) {
      if (!request.body.noreply) {
        response.writeHead(400);
        response.write(
          "GitHub upload failed: missing organisation/project/ref."
        );
      }
      response.end();
      return;
    }
    const URL =
      "https://api.github.com/repos/" +
      encodeURIComponent(githubUser) +
      "/" +
      encodeURIComponent(githubProject) +
      "/tarball/" +
      encodeURIComponent(githubRef);
    const fileName =
      githubUser + "_" + githubProject + "_" + githubRef + ".tar.gz"; // doesn't really matter
    const filePath = "/tmp/" + fileName;
    const file = fs.createWriteStream(filePath);
    let responded = false;

    const failGithubUpload = function (msg: string, err?) {
      if (responded) return;
      responded = true;
      if (err) logger.error("GitHub upload failed: " + err);
      try {
        file.destroy();
      } catch (destroyError) {
        logger.warn("GitHub upload stream cleanup failed: " + destroyError);
      }
      unlink(filePath);
      if (!request.body.noreply) {
        response.writeHead(502);
        response.write(msg);
      }
      response.end();
    };

    const successGithubUpload = function () {
      if (responded) return;
      responded = true;
      // update request files[]
      request.files = [{ path: filePath, originalname: fileName }];
      fileUpload2(request, response);
    };

    const downloadGithubArchive = function (
      downloadURL: string,
      redirectsLeft
    ) {
      if (responded) return;
      if (redirectsLeft < 0) {
        failGithubUpload("GitHub download failed: too many redirects.");
        return;
      }
      const req = https.get(
        downloadURL,
        {
          headers: {
            "User-Agent": "Macaulay2Web",
            Accept: "application/vnd.github+json",
          },
        },
        function (res) {
          if (
            res.statusCode > 300 &&
            res.statusCode < 400 &&
            res.headers.location
          ) {
            res.resume(); // avoid leaking sockets
            const nextURL = url.parse(res.headers.location).hostname
              ? res.headers.location
              : url.resolve(downloadURL, res.headers.location);
            downloadGithubArchive(nextURL, redirectsLeft - 1);
            return;
          }
          if (res.statusCode !== 200) {
            const status = res.statusCode || 0;
            res.resume(); // avoid leaking sockets
            failGithubUpload("GitHub download failed (HTTP " + status + ").");
            return;
          }
          res.on("error", function (streamErr) {
            failGithubUpload(
              "GitHub download failed. Please try again later.",
              streamErr
            );
          });
          res.pipe(file);
        }
      );
      req.setTimeout(20000, function () {
        req.destroy(new Error("GitHub download timed out"));
      });
      req.on("error", function (reqErr) {
        failGithubUpload(
          "GitHub download failed. Please try again later.",
          reqErr
        );
      });
    };

    file
      .on("finish", function () {
        successGithubUpload();
      })
      .on("error", function (err) {
        failGithubUpload(
          "GitHub download failed. Please try again later.",
          err
        );
      });
    downloadGithubArchive(URL, 5);
    return;
  }
  if (!request.files || request.files.length == 0) return;
  if (request.body.tutorial) {
    const file = request.files[0];
    logger.info("Tutorial upload " + file.originalname);
    const safeName = sanitizeTutorialFileName(file.originalname);
    if (!safeName) {
      if (!request.body.noreply) {
        response.writeHead(400);
        response.write("Invalid tutorial file name.");
      }
      response.end();
      unlink(file.path);
      return;
    }
    // move to tutorial directory
    const fileName = path.resolve(tutorialsFolder, safeName);
    if (!isPathInside(tutorialsFolder, fileName)) {
      if (!request.body.noreply) {
        response.writeHead(400);
        response.write("Invalid tutorial target path.");
      }
      response.end();
      unlink(file.path);
      return;
    }
    fs.copyFile(file.path, fileName, (err) => {
      if (err) {
        if (!request.body.noreply) {
          response.writeHead(500);
          response.write("File upload failed. Please try again later.");
          response.end();
        } else response.end();
        unlink(file.path);
        return;
      }
      unlink(file.path);
      if (fileName.endsWith(".tar.gz")) {
        extractTutorialArchive(fileName, tutorialsFolder, (extractError) => {
          unlink(fileName);
          if (!request.body.noreply) {
            if (extractError) {
              response.writeHead(400);
              response.write(
                "Tutorial archive contains invalid paths or could not be unpacked."
              );
            } else response.writeHead(200);
          }
          response.end();
          if (extractError) {
            logger.error("Tutorial extraction failed: " + extractError);
          }
        });
      } else {
        if (!request.body.noreply) response.writeHead(200);
        response.end();
      }
    });
    return;
  }
  fileUpload2(request, response);
};
const fileUpload2 = function (request, response) {
  const fileList = request.files;
  const id = request.body.id;
  const client = id && clients[id] && clients[id].instance ? clients[id] : null;
  if (client && !markContainerUsed(client)) {
    fileList.forEach((file) => unlink(file.path));
    response.sendStatus(503);
    return;
  }
  if (client) logger.info("File upload", client);

  let str = "";
  let errorFlag = false;
  let nFiles = fileList.length;
  nFiles = fileList.length;
  fileList.forEach(
    client
      ? (file) => {
          uploadToInstance(
            client,
            file.path,
            file.originalname,
            function (msg, err) {
              if (err) errorFlag = true;
              else {
                str += msg;
                emitViaClientSockets(client, "filechanged", {
                  fileName: file.originalname,
                  hash: request.body.hash,
                });
              }
              nFiles--;
              if (nFiles == 0) {
                if (!request.body.noreply)
                  if (errorFlag) {
                    response.writeHead(500);
                    response.write(
                      "File upload failed. Please try again later.<br/><b>" +
                        str +
                        "</b>"
                    );
                  } else {
                    response.writeHead(200);
                    response.write(
                      "The following files have been uploaded and can be used in your session:<br/><b>" +
                        str +
                        "</b>"
                    );
                  }
                response.end();
              }
            }
          );
        }
      : (file) => unlink(file.path)
  );
  if (!client) {
    response.writeHead(400);
    response.end();
  }
};

const unhandled = function (request, response) {
  logger.warn("Request for something we don't serve: " + request.url);
  response.writeHead(404, "Request for something we don't serve.");
  response.write("2^2*101"); // TODO: something nicer
  response.end();
};

const initializeServer = function () {
  const favicon = require("serve-favicon");
  const serveStatic = require("serve-static"); // or could use the equivalent express.static
  const serveIndex = require("serve-index");
  const expressWinston = require("express-winston");
  serveStatic.mime.define({ "text/plain": ["m2"] }); // declare m2 files as plain text for browsing purposes

  app.use(expressWinston.logger(logger));
  app.use(favicon(staticFolder + "favicon.ico"));
  app.post("/upload/", upload.array("files[]"), fileUpload);
  app.use("/share/", function (request, response) {
    response.redirect(301, "/usr/share/" + request.url.substring(1));
  });
  app.use("/common/share/", function (request, response) {
    response.redirect(301, "/usr/share/" + request.url.substring(1));
  });
  app.use("/usr/share/", serveStatic("/usr/share"), serveIndex("/usr/share")); // optionally, serve documentation locally and allow browsing
  app.use(serveStatic(staticFolder, { dotfiles: "allow" }));
  app.use(fileDownload);
  app.use(unhandled);
};

const clientExistenceCheck = function (clientId: string): Client {
  logger.info("Checking existence of client with id " + clientId);
  if (!clients[clientId]) {
    clients[clientId] = new Client(clientId);
  }
  return clients[clientId];
};

const sanitizeClient = function (
  client: Client,
  next?,
  clearSavedOutput = false
) {
  if (!client.saneState) {
    logger.warn("Is already being sanitized", client);
    if (next) next(false);
    return;
  }
  logger.info("Sanitizing", client);
  client.saneState = false;
  // Avoid stuck sanitizer. shouldn't happen in theory...
  setTimeout(function () {
    client.saneState = true;
  }, 30000); // 30 secs
  // first check for instance (i.e. docker)
  getInstance(client, function () {
    // then for channel to M2
    if (!client.channel || !client.channel.writable) {
      spawnMathProgram(client, function (success: boolean) {
        if (success) {
          //          emitViaClientSockets(client, "output", webAppTags.CellEnd + "\n"); // to make it look nicer
          if (clearSavedOutput) {
            client.savedOutput = "";
            client.savedOutputDropping = false;
          }
          client.saneState = true;
          unusedContainers.readyToUse(client);
          if (next) next(true);
        } else {
          // Remove the unusable container before creating its replacement.
          instanceManager.removeInstanceFromId(
            client.id,
            function (removalError) {
              if (removalError) {
                logger.error(
                  "Could not remove unusable instance: " + removalError,
                  client
                );
                client.saneState = true;
                if (next) next(false);
                return;
              }
              setTimeout(function () {
                client.saneState = true;
                sanitizeClient(client, next, clearSavedOutput);
              }, 3000);
            }
          );
        }
      });
    } else {
      logger.info("Has mathProgram instance", client);
      client.saneState = true;
      unusedContainers.readyToUse(client);
      if (next) next(true);
    }
  });
};

const writeMsgOnStream = function (client: Client, msg: string) {
  client.channel.stdin.write(msg, function (err) {
    if (err) {
      logger.error("write failed: " + err, client);
      if (client.channel && !client.channel.writable) client.channel = null;
      sanitizeClient(client, function (success: boolean) {
        if (success) checkAndWrite(client, msg, true);
      });
    }
  });
};

const short = function (msg: string) {
  if (!msg) return "";
  let shortMsg = msg
    .substring(0, 50)
    .replace(/[^\x20-\x7F]/g, " ")
    .trim();
  if (msg.length > 50) shortMsg += "...[" + msg.length + "]";
  return shortMsg;
};

const checkAndWrite = function (
  client: Client,
  msg: string,
  alreadyRetried = false
) {
  if (!client.instance || !client.channel || !client.channel.writable) {
    if (alreadyRetried) {
      logger.error("Input failed after respawning M2", client);
      return;
    }
    sanitizeClient(client, function (success: boolean) {
      if (success) checkAndWrite(client, msg, true);
    });
  } else {
    client.instance.numInputs++;
    writeMsgOnStream(client, msg);
  }
};

const socketInputAction = function (socket: Socket, client: Client) {
  return function (msg: unknown) {
    if (typeof msg !== "string") {
      let payloadType: string = typeof msg;
      if (msg === null) payloadType = "null";
      else if (Array.isArray(msg)) payloadType = "array";
      else if (Buffer.isBuffer(msg)) payloadType = "buffer";
      logger.warn(
        "Rejected malformed input: " +
          JSON.stringify({
            reason: "input must be a string",
            socketId: socket.id,
            address: socket.handshake.address,
            transport: socket.conn?.transport?.name,
            userAgent: socket.handshake.headers?.["user-agent"]?.slice(0, 256),
            payloadType,
          }),
        client
      );
      return;
    }
    if (!markContainerUsed(client)) return;
    logger.info("Receiving input: " + short(msg), client);
    if (msg == "\x03") clearCompletionOutputBuffer(client);
    //      updateLastActiveTime(client); // only output now triggers that
    if (client.saneState) {
      if (msg !== "\x03") resetOutputForInput(client.outputProtection);
      checkAndWrite(client, msg);
    } else logger.warn("Input failed, client being sanitized", client);
  };
};

const socketCompletionRequestAction = function (
  socket: Socket,
  client: Client
) {
  return function (request: { id?: string; prefix?: string }) {
    const id = request && request.id;
    const prefix = request && request.prefix;
    if (
      typeof id !== "string" ||
      !/^[A-Za-z0-9_-]{1,96}$/.test(id) ||
      typeof prefix !== "string" ||
      !/^[A-Za-z0-9]{1,128}$/.test(prefix)
    ) {
      logger.warn("Rejecting malformed completion request", client);
      return;
    }
    if (
      !client.saneState ||
      !client.channel ||
      !client.channel.writable ||
      !markContainerUsed(client)
    ) {
      safeEmit(socket, "completion-response", { id, completions: null });
      return;
    }
    const msg =
      completionProtocol.RequestStart +
      id +
      "\t" +
      prefix +
      completionProtocol.End;
    client.channel.stdin.write(msg, function (err) {
      if (err) {
        logger.error("completion request write failed: " + err, client);
        safeEmit(socket, "completion-response", { id, completions: null });
      }
    });
  };
};

const socketResetAction = function (socket: Socket, client: Client) {
  return function () {
    if (!markContainerUsed(client)) return;
    logger.info("Received reset", client);
    systemChat(client, "Resetting M2.");
    if (client.saneState) {
      emitViaOtherClientSockets(client, socket, "terminal-reset", null);
      if (client.channel) killMathProgram(client);
      sanitizeClient(client, null, true);
    } else logger.warn("Reset failed, client being sanitized", client);
  };
};

const socketRestoreAction = function (socket: Socket, client: Client) {
  return function () {
    logger.info("Restoring output", client);
    safeEmit(socket, "output", client.savedOutput); // send previous output
  };
};

const socketFileExists = function (socket: Socket, client: Client) {
  return function (fileName: string, callback) {
    downloadFromInstance(client, fileName, callback);
  };
};

const socketDeleteFile = function (socket: Socket, client: Client) {
  return function (fileName: string, callback) {
    deleteFromInstance(client, fileName, callback);
  };
};

const validateId = function (s): string {
  if (s === undefined) return undefined;
  s = s.replace(/[^A-Za-z0-9_-]/g, "");
  return s == "" ? undefined : s;
};

const attachSocketHandlers = function (socketServer: Server) {
  socketServer.on("connection", function (socket: Socket) {
    logger.info("Incoming new connection");
    const version = socket.handshake.query.version;
    if (options.version && version != options.version) {
      safeEmit(
        socket,
        "output",
        "Client/server version mismatch. Please refresh your page.\n"
      );
      disconnectSocket(socket);
      return; // brutal
    }
    let clientId: string = getClientId(socket);
    if (clientId === "failed") {
      logger.info("Disconnecting for failed authentication");
      disconnectSocket(socket);
      return;
    }
    if (clientId === undefined) {
      // need new one
      clientId = getNewId(clients);
    }

    const client = clientExistenceCheck(clientId);
    logger.info("Connected", client);
    addNewSocket(client, socket);
    socket.on("input", socketInputAction(socket, client));
    socket.on(
      "completion-request",
      socketCompletionRequestAction(socket, client)
    );
    socket.on("reset", socketResetAction(socket, client));
    socket.on("chat", socketChatAction(socket, client));
    socket.on("restore", socketRestoreAction(socket, client));
    socket.on("disconnect", socketDisconnectAction(socket, client));
    socket.on("error", socketErrorAction(client));
    socket.on("fileexists", socketFileExists(socket, client));
    socket.on("deletefile", socketDeleteFile(socket, client));
    unusedContainers.afterRemoval(client, () => {
      if (!socket.connected) return;
      sanitizeClient(client, function () {
        safeEmit(socket, "instance", clientId);
      });
    });
  });
};

const listenHttp = function () {
  const httpServer = http.createServer(app);
  io = new Server(httpServer, { pingTimeout: 30000 });
  attachSocketHandlers(io);
  const listener = httpServer.listen(serverConfig.port);
  logger.info("Server running on " + (listener.address() as AddressInfo).port);
  return listener;
};

const listenGreenlock = function () {
  const greenlock = require("greenlock-express");

  const httpsWorker = function (glx) {
    const httpsServer = glx.httpsServer();
    io = new Server(httpsServer, { pingTimeout: 30000 });
    attachSocketHandlers(io);
    glx.serveApp(app);
  };

  greenlock
    .init({
      packageRoot: path.join(__dirname, "/../.."),
      maintainerEmail: serverConfig.maintainerEmail,
      configDir: serverConfig.greenlockConfigDir,
      cluster: false,
    })
    .ready(httpsWorker);

  logger.info("Greenlock HTTP server running on " + serverConfig.port);
  logger.info("Greenlock HTTPS server running on " + serverConfig.httpsPort);
};

const listen = function () {
  if (serverConfig.httpsMode === "greenlock") return listenGreenlock();
  if (serverConfig.httpsMode && serverConfig.httpsMode !== "off") {
    logger.error("Unknown HTTPS mode " + serverConfig.httpsMode);
    throw new Error("Unknown HTTPS mode " + serverConfig.httpsMode);
  }
  return listenHttp();
};

const getClientIdAuth = function (authOption: boolean) {
  if (authOption) {
    const auth = require("http-auth");
    const basic = auth.basic({
      realm: "Please enter your username and password.",
      file: path.join(__dirname, "/../../public/users.htpasswd"),
    });
    app.use(auth.connect(basic));
    return function (socket: Socket) {
      if (socket.handshake.query.id)
        logger.warn("Ignoring userId command line");
      try {
        return Buffer.from(
          socket.request.headers.authorization.split(" ").pop(),
          "base64"
        )
          .toString()
          .split(":")[0];
      } catch (error) {
        return "failed";
      }
    };
  } else
    return function (socket: Socket) {
      return validateId(socket.handshake.query.id);
    };
};

const mathServer = function (o) {
  options = o;
  serverConfig = options.serverConfig;

  if (!options.manager) {
    logger.error("error, no container management given");
    throw new Error("No CONTAINERS!");
  }

  getClientId = getClientIdAuth(options.authentication);
  const resources = options.perContainerResources;
  const hostConfig = options.hostConfig;
  const guestInstance = options.startInstance;
  instanceManager = new options.manager(resources, hostConfig, guestInstance);

  instanceManager.recoverInstances(function () {
    logger.info("Start init");
    initializeServer();
    listen();
  });
};

export {
  mathServer,
  socketInputAction,
  emitViaClientSockets,
  safeEmit,
  io,
  short,
  clients,
  options,
  staticFolder,
  unlink,
  sshCredentials,
  instanceManager,
  markContainerUsed,
  beginContainerRead,
  expectMathProgramClose,
  notifyExpectedMathProgramStop,
};
