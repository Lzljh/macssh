package main

import (
	"bytes"
	crand "crypto/rand"
	"embed"
	"encoding/base64"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"io/fs"
	"log"
	"math"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/gorilla/websocket"
	"github.com/pkg/sftp"
	"go.bug.st/serial"
	"golang.org/x/crypto/ssh"
	"golang.org/x/crypto/ssh/agent"
)

//go:embed static
var staticFS embed.FS

var upgrader = websocket.Upgrader{
	ReadBufferSize:  4096,
	WriteBufferSize: 4096,
	CheckOrigin:     func(r *http.Request) bool { return true },
}

type ConnRequest struct {
	Host       string `json:"host"`
	Port       int    `json:"port"`
	Username   string `json:"username"`
	AuthMethod string `json:"authMethod"`
	Password   string `json:"password"`
	KeyPath    string `json:"keyPath"`
	Passphrase string `json:"passphrase"`
	Cols       int    `json:"cols"`
	Rows       int    `json:"rows"`
}

type ClientMessage struct {
	Type string `json:"type"`
	Data string `json:"data,omitempty"`
	Cols int    `json:"cols,omitempty"`
	Rows int    `json:"rows,omitempty"`
}

type ServerMessage struct {
	Type string `json:"type"`
	Data string `json:"data,omitempty"`
}

func sendMsg(ws *websocket.Conn, m ServerMessage) {
	_ = ws.WriteJSON(m)
}

func expandPath(p string) string {
	if strings.HasPrefix(p, "~") {
		home, err := os.UserHomeDir()
		if err == nil {
			if p == "~" {
				return home
			}
			if strings.HasPrefix(p, "~/") || strings.HasPrefix(p, "~\\") {
				return filepath.Join(home, p[2:])
			}
		}
	}
	return p
}

func loadSigner(path, passphrase string) (ssh.Signer, error) {
	key, err := os.ReadFile(expandPath(path))
	if err != nil {
		return nil, err
	}
	if passphrase != "" {
		return ssh.ParsePrivateKeyWithPassphrase(key, []byte(passphrase))
	}
	signer, err := ssh.ParsePrivateKey(key)
	if err != nil {
		var pe *ssh.PassphraseMissingError
		if errors.As(err, &pe) {
			return nil, errors.New("该私钥需要口令(passphrase)")
		}
		return nil, err
	}
	return signer, nil
}

func buildAuthMethods(req ConnRequest) ([]ssh.AuthMethod, error) {
	auths := []ssh.AuthMethod{}
	switch req.AuthMethod {
	case "password":
		if req.Password == "" {
			return nil, errors.New("未填写密码")
		}
		auths = append(auths, ssh.Password(req.Password))
	case "key":
		if req.KeyPath == "" {
			return nil, errors.New("未填写私钥路径")
		}
		signer, err := loadSigner(req.KeyPath, req.Passphrase)
		if err != nil {
			return nil, err
		}
		auths = append(auths, ssh.PublicKeys(signer))
	default:
		if req.Password != "" {
			auths = append(auths, ssh.Password(req.Password))
		} else {
			for _, name := range []string{"id_ed25519", "id_rsa", "id_ecdsa"} {
				signer, err := loadSigner(filepath.Join("~/.ssh", name), "")
				if err == nil {
					auths = append(auths, ssh.PublicKeys(signer))
					break
				}
			}
		}
		if sock := os.Getenv("SSH_AUTH_SOCK"); sock != "" {
			if conn, err := net.Dial("unix", sock); err == nil {
				signers, err := agent.NewClient(conn).Signers()
				if err == nil && len(signers) > 0 {
					auths = append(auths, ssh.PublicKeys(signers...))
				}
			}
		}
	}
	if len(auths) == 0 {
		return nil, errors.New("没有可用的认证方式")
	}
	return auths, nil
}

func handleWS(w http.ResponseWriter, r *http.Request) {
	ws, err := upgrader.Upgrade(w, r, nil)
	if err != nil {
		return
	}
	defer ws.Close()
	ws.SetReadDeadline(time.Now().Add(90 * time.Second))
	ws.SetPongHandler(func(string) error {
		return ws.SetReadDeadline(time.Now().Add(90 * time.Second))
	})

	var req ConnRequest
	if err := ws.ReadJSON(&req); err != nil {
		return
	}
	req.Host = strings.TrimSpace(req.Host)
	if req.Port <= 0 {
		req.Port = 22
	}
	if req.Host == "" || req.Username == "" {
		sendMsg(ws, ServerMessage{Type: "error", Data: "主机和用户名不能为空"})
		return
	}

	auths, err := buildAuthMethods(req)
	if err != nil {
		sendMsg(ws, ServerMessage{Type: "error", Data: err.Error()})
		return
	}

	cfg := &ssh.ClientConfig{
		User:            req.Username,
		Auth:            auths,
		HostKeyCallback: ssh.InsecureIgnoreHostKey(),
		Timeout:         12 * time.Second,
	}

	addr := net.JoinHostPort(req.Host, strconv.Itoa(req.Port))
	client, err := ssh.Dial("tcp", addr, cfg)
	if err != nil {
		sendMsg(ws, ServerMessage{Type: "error", Data: "连接失败: " + err.Error()})
		return
	}
	defer client.Close()

	session, err := client.NewSession()
	if err != nil {
		sendMsg(ws, ServerMessage{Type: "error", Data: "创建会话失败: " + err.Error()})
		return
	}
	defer session.Close()

	cols, rows := req.Cols, req.Rows
	if cols < 10 {
		cols = 80
	}
	if rows < 5 {
		rows = 24
	}
	modes := ssh.TerminalModes{
		ssh.ECHO:          1,
		ssh.TTY_OP_ISPEED: 115200,
		ssh.TTY_OP_OSPEED: 115200,
	}
	if err := session.RequestPty("xterm-256color", rows, cols, modes); err != nil {
		sendMsg(ws, ServerMessage{Type: "error", Data: "申请终端失败: " + err.Error()})
		return
	}

	stdin, err := session.StdinPipe()
	if err != nil {
		sendMsg(ws, ServerMessage{Type: "error", Data: err.Error()})
		return
	}
	stdout, err := session.StdoutPipe()
	if err != nil {
		sendMsg(ws, ServerMessage{Type: "error", Data: err.Error()})
		return
	}

	if err := session.Shell(); err != nil {
		sendMsg(ws, ServerMessage{Type: "error", Data: "启动 shell 失败: " + err.Error()})
		return
	}

	sid := registerSession(client)
	defer unregisterSession(sid)
	sendMsg(ws, ServerMessage{Type: "open", Data: sid})

	var wm sync.Mutex
	writeMsg := func(m ServerMessage) bool {
		wm.Lock()
		defer wm.Unlock()
		_ = ws.SetWriteDeadline(time.Now().Add(15 * time.Second))
		return ws.WriteJSON(m) == nil
	}

	go func() {
		buf := make([]byte, 32*1024)
		for {
			n, err := stdout.Read(buf)
			if n > 0 {
				if !writeMsg(ServerMessage{
					Type: "output",
					Data: base64.StdEncoding.EncodeToString(buf[:n]),
				}) {
					return
				}
			}
			if err != nil {
				writeMsg(ServerMessage{Type: "closed", Data: "远程会话已结束"})
				_ = ws.Close()
				return
			}
		}
	}()

	done := make(chan struct{})
	defer close(done)
	go func() {
		t := time.NewTicker(25 * time.Second)
		defer t.Stop()
		for {
			select {
			case <-done:
				return
			case <-t.C:
				wm.Lock()
				_ = ws.SetWriteDeadline(time.Now().Add(15 * time.Second))
				_ = ws.WriteMessage(websocket.PingMessage, nil)
				wm.Unlock()
				go client.SendRequest("keepalive@openssh.com", true, nil)
			}
		}
	}()

	for {
		var msg ClientMessage
		if err := ws.ReadJSON(&msg); err != nil {
			break
		}
		switch msg.Type {
		case "input":
			if _, err := stdin.Write([]byte(msg.Data)); err != nil {
				log.Printf("stdin 写入失败: %v", err)
			}
		case "resize":
			if msg.Cols > 0 && msg.Rows > 0 {
				_ = session.WindowChange(msg.Rows, msg.Cols)
			}
		}
	}
}

type liveSession struct {
	client *ssh.Client
	mu     sync.Mutex
	sftp   *sftp.Client
}

func (ls *liveSession) sftpClient() (*sftp.Client, error) {
	ls.mu.Lock()
	defer ls.mu.Unlock()
	if ls.sftp != nil {
		return ls.sftp, nil
	}
	cl, err := sftp.NewClient(ls.client)
	if err != nil {
		return nil, errors.New("无法打开 SFTP 通道（服务器可能禁用了 sftp 子系统）")
	}
	ls.sftp = cl
	return cl, nil
}

var sessMu sync.Mutex
var liveSessions = make(map[string]*liveSession)

func registerSession(c *ssh.Client) string {
	buf := make([]byte, 8)
	randRead(buf)
	id := hexEncode(buf)
	sessMu.Lock()
	liveSessions[id] = &liveSession{client: c}
	sessMu.Unlock()
	return id
}

func unregisterSession(sid string) {
	sessMu.Lock()
	ls := liveSessions[sid]
	delete(liveSessions, sid)
	sessMu.Unlock()
	if ls != nil {
		ls.mu.Lock()
		if ls.sftp != nil {
			_ = ls.sftp.Close()
			ls.sftp = nil
		}
		ls.mu.Unlock()
	}
}

func lookupSession(sid string) *liveSession {
	sessMu.Lock()
	defer sessMu.Unlock()
	return liveSessions[sid]
}

func randRead(b []byte) {
	_, _ = crand.Read(b)
}

func hexEncode(b []byte) string {
	const digits = "0123456789abcdef"
	out := make([]byte, len(b)*2)
	for i, v := range b {
		out[i*2] = digits[v>>4]
		out[i*2+1] = digits[v&0x0f]
	}
	return string(out)
}

type fiWrapper struct {
	name string
	fi   os.FileInfo
}

func (w fiWrapper) Name() string       { return w.name }
func (w fiWrapper) Size() int64        { return w.fi.Size() }
func (w fiWrapper) Mode() os.FileMode  { return w.fi.Mode() }
func (w fiWrapper) ModTime() time.Time { return w.fi.ModTime() }
func (w fiWrapper) IsDir() bool        { return w.fi.IsDir() }
func (w fiWrapper) Sys() interface{}   { return w.fi.Sys() }

type apiReq struct {
	Sid        string `json:"sid,omitempty"`
	Host       string `json:"host,omitempty"`
	Port       string `json:"port,omitempty"`
	Path       string `json:"path,omitempty"`
	NewPath    string `json:"newPath,omitempty"`
	LocalDir   string `json:"localDir,omitempty"`
	LocalPath  string `json:"localPath,omitempty"`
	RemotePath string `json:"remotePath,omitempty"`
	RemoteDir  string `json:"remoteDir,omitempty"`
	Baud       int    `json:"baud,omitempty"`
	DataBits   int    `json:"dataBits,omitempty"`
	Parity     string `json:"parity,omitempty"`
	StopBits   int    `json:"stopBits,omitempty"`
	Flow       string `json:"flow,omitempty"`
	Yaml       string `json:"yaml,omitempty"`
	Res        string `json:"res,omitempty"`
	NS         string `json:"ns,omitempty"`
	Name       string `json:"name,omitempty"`
	Container  string `json:"container,omitempty"`
}

type fileInfoJSON struct {
	Name    string `json:"name"`
	Size    int64  `json:"size"`
	IsDir   bool   `json:"isDir"`
	Mode    string `json:"mode"`
	ModTime int64  `json:"modTime"`
}

func writeErr(w http.ResponseWriter, code int, msg string) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(map[string]string{"error": msg})
}

func writeOK(w http.ResponseWriter, extra map[string]interface{}) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	m := map[string]interface{}{"ok": true}
	for k, v := range extra {
		m[k] = v
	}
	_ = json.NewEncoder(w).Encode(m)
}

func cleanRemotePath(dir, name string) string {
	p := dir
	if !strings.HasSuffix(p, "/") {
		p += "/"
	}
	return p + name
}

func handleSFTPList(w http.ResponseWriter, r *http.Request) {
	sid := r.URL.Query().Get("sid")
	path := r.URL.Query().Get("path")
	if path == "" {
		path = "/"
	}
	ls := lookupSession(sid)
	if ls == nil {
		writeErr(w, http.StatusNotFound, "会话不存在或已断开")
		return
	}
	cl, err := ls.sftpClient()
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	entries, err := cl.ReadDir(path)
	if err != nil {
		writeErr(w, http.StatusBadRequest, "读取目录失败: "+err.Error())
		return
	}
	list := make([]fileInfoJSON, 0, len(entries))
	for _, e := range entries {
		isDir := e.IsDir()
		if !isDir && e.Mode()&os.ModeSymlink != 0 {
			if fi, err := cl.Stat(cleanRemotePath(path, e.Name())); err == nil {
				isDir = fi.IsDir()
				if isDir {
					e = fiWrapper{name: e.Name(), fi: fi}
				}
			}
		}
		list = append(list, fileInfoJSON{
			Name:    e.Name(),
			Size:    e.Size(),
			IsDir:   isDir,
			Mode:    e.Mode().String(),
			ModTime: e.ModTime().UnixMilli(),
		})
	}
	payload := map[string]interface{}{"ok": true, "path": path, "files": list}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	_ = json.NewEncoder(w).Encode(payload)
}

func sftpOpDispatch(w http.ResponseWriter, r *http.Request, op func(req apiReq, cl *sftp.Client) error) {
	var req apiReq
	if err := json.NewDecoder(io.LimitReader(r.Body, 1<<20)).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, "请求格式错误")
		return
	}
	ls := lookupSession(req.Sid)
	if ls == nil {
		writeErr(w, http.StatusNotFound, "会话不存在或已断开")
		return
	}
	cl, err := ls.sftpClient()
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	if err := op(req, cl); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	writeOK(w, nil)
}

func remoteRemoveAll(cl *sftp.Client, path string) error {
	fi, err := cl.Stat(path)
	if err != nil {
		return err
	}
	if !fi.IsDir() {
		return cl.Remove(path)
	}
	entries, err := cl.ReadDir(path)
	if err != nil {
		return err
	}
	for _, e := range entries {
		if err := remoteRemoveAll(cl, cleanRemotePath(path, e.Name())); err != nil {
			return err
		}
	}
	return cl.RemoveDirectory(path)
}

func handleSFTPMkdir(w http.ResponseWriter, r *http.Request) {
	sftpOpDispatch(w, r, func(req apiReq, cl *sftp.Client) error {
		if req.Path == "" {
			return errors.New("缺少路径")
		}
		return cl.Mkdir(req.Path)
	})
}

func handleSFTPDelete(w http.ResponseWriter, r *http.Request) {
	sftpOpDispatch(w, r, func(req apiReq, cl *sftp.Client) error {
		if req.Path == "" || req.Path == "/" {
			return errors.New("路径无效")
		}
		return remoteRemoveAll(cl, req.Path)
	})
}

func handleSFTPRename(w http.ResponseWriter, r *http.Request) {
	sftpOpDispatch(w, r, func(req apiReq, cl *sftp.Client) error {
		if req.Path == "" || req.NewPath == "" {
			return errors.New("缺少路径参数")
		}
		return cl.Rename(req.Path, req.NewPath)
	})
}

func expandHome(p string) string {
	return expandPath(p)
}

func handleTransferDown(w http.ResponseWriter, r *http.Request) {
	var req apiReq
	if err := json.NewDecoder(io.LimitReader(r.Body, 1<<20)).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, "请求格式错误")
		return
	}
	ls := lookupSession(req.Sid)
	if ls == nil {
		writeErr(w, http.StatusNotFound, "会话不存在或已断开")
		return
	}
	localDir := expandHome(strings.TrimSpace(req.LocalDir))
	if localDir == "" {
		home, _ := os.UserHomeDir()
		localDir = filepath.Join(home, "Downloads", "MacSSH")
	}
	if err := os.MkdirAll(localDir, 0o755); err != nil {
		writeErr(w, http.StatusBadRequest, "创建本地目录失败: "+err.Error())
		return
	}
	cl, err := ls.sftpClient()
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	src, err := cl.Open(req.RemotePath)
	if err != nil {
		writeErr(w, http.StatusBadRequest, "打开远程文件失败: "+err.Error())
		return
	}
	defer src.Close()
	base := filepath.Base(req.RemotePath)
	dst, err := os.OpenFile(filepath.Join(localDir, base), os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o644)
	if err != nil {
		writeErr(w, http.StatusBadRequest, "写入本地文件失败: "+err.Error())
		return
	}
	defer dst.Close()
	n, err := io.Copy(dst, src)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "传输中断: "+err.Error())
		return
	}
	writeOK(w, map[string]interface{}{"localPath": filepath.Join(localDir, base), "bytes": n})
}

func handleTransferUp(w http.ResponseWriter, r *http.Request) {
	var req apiReq
	if err := json.NewDecoder(io.LimitReader(r.Body, 1<<20)).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, "请求格式错误")
		return
	}
	ls := lookupSession(req.Sid)
	if ls == nil {
		writeErr(w, http.StatusNotFound, "会话不存在或已断开")
		return
	}
	localPath := expandHome(strings.TrimSpace(req.LocalPath))
	st, err := os.Stat(localPath)
	if err != nil {
		writeErr(w, http.StatusBadRequest, "本地文件不存在")
		return
	}
	if st.IsDir() {
		writeErr(w, http.StatusBadRequest, "只能上传文件，不能上传目录")
		return
	}
	cl, err := ls.sftpClient()
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	dst, err := cl.Create(cleanRemotePath(req.RemoteDir, filepath.Base(localPath)))
	if err != nil {
		writeErr(w, http.StatusBadRequest, "创建远程文件失败: "+err.Error())
		return
	}
	defer dst.Close()
	src, err := os.Open(localPath)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	defer src.Close()
	n, err := io.Copy(dst, src)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "上传中断: "+err.Error())
		return
	}
	writeOK(w, map[string]interface{}{"bytes": n})
}

func handleLocalList(w http.ResponseWriter, r *http.Request) {
	path := r.URL.Query().Get("path")
	if path == "" {
		home, _ := os.UserHomeDir()
		path = home
	}
	path = expandHome(path)
	entries, err := os.ReadDir(path)
	if err != nil {
		writeErr(w, http.StatusBadRequest, "读取目录失败: "+err.Error())
		return
	}
	list := make([]fileInfoJSON, 0, len(entries))
	for _, e := range entries {
		info, err := e.Info()
		if err != nil {
			continue
		}
		list = append(list, fileInfoJSON{
			Name:    e.Name(),
			Size:    info.Size(),
			IsDir:   e.IsDir(),
			Mode:    info.Mode().String(),
			ModTime: info.ModTime().UnixMilli(),
		})
	}
	sortLocal(list)
	payload := map[string]interface{}{"ok": true, "path": path, "files": list}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	_ = json.NewEncoder(w).Encode(payload)
}

func sortLocal(list []fileInfoJSON) {
	sort.Slice(list, func(i, j int) bool {
		a, b := list[i], list[j]
		if a.IsDir != b.IsDir {
			return a.IsDir
		}
		return strings.ToLower(a.Name) < strings.ToLower(b.Name)
	})
}

func handleSerialPorts(w http.ResponseWriter, r *http.Request) {
	ports, err := serial.GetPortsList()
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "枚举串口失败: "+err.Error())
		return
	}
	filtered := make([]string, 0, len(ports))
	for _, p := range ports {
		base := filepath.Base(p)
		if strings.HasPrefix(base, "cu.Bluetooth-Incoming") || strings.HasPrefix(base, "tty.Bluetooth-Incoming") ||
			strings.HasPrefix(base, "cu.iAP") || strings.HasPrefix(base, "tty.iAP") {
			continue
		}
		filtered = append(filtered, p)
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	_ = json.NewEncoder(w).Encode(map[string]interface{}{"ok": true, "ports": filtered})
}

var serialParity = map[string]serial.Parity{
	"N": serial.NoParity, "E": serial.EvenParity, "O": serial.OddParity,
	"M": serial.MarkParity, "S": serial.SpaceParity,
}

func handleWSSerial(w http.ResponseWriter, r *http.Request) {
	ws, err := upgrader.Upgrade(w, r, nil)
	if err != nil {
		return
	}
	defer ws.Close()
	ws.SetReadDeadline(time.Now().Add(90 * time.Second))
	ws.SetPongHandler(func(string) error {
		return ws.SetReadDeadline(time.Now().Add(90 * time.Second))
	})

	var req apiReq
	if err := ws.ReadJSON(&req); err != nil {
		return
	}
	if req.Port == "" {
		sendMsg(ws, ServerMessage{Type: "error", Data: "未指定串口设备"})
		return
	}
	baud := req.Baud
	if baud <= 0 {
		baud = 9600
	}
	dataBits := req.DataBits
	if dataBits < 5 || dataBits > 8 {
		dataBits = 8
	}
	stopBits := serial.OneStopBit
	if req.StopBits == 2 {
		stopBits = serial.TwoStopBits
	} else if req.StopBits == 15 {
		stopBits = serial.OnePointFiveStopBits
	}
	parity, ok := serialParity[strings.ToUpper(req.Parity)]
	if !ok {
		parity = serial.NoParity
	}

	port, err := serial.Open(req.Port, &serial.Mode{
		BaudRate: baud,
		DataBits: dataBits,
		Parity:   parity,
		StopBits: stopBits,
	})
	if err != nil {
		sendMsg(ws, ServerMessage{Type: "error", Data: "打开串口失败: " + err.Error()})
		return
	}
	defer port.Close()

	sendMsg(ws, ServerMessage{Type: "open"})

	go func() {
		buf := make([]byte, 4096)
		for {
			n, err := port.Read(buf)
			if n > 0 {
				if !writeWS(ws, ServerMessage{
					Type: "output",
					Data: base64.StdEncoding.EncodeToString(buf[:n]),
				}) {
					return
				}
			}
			if err != nil {
				writeWS(ws, ServerMessage{Type: "closed", Data: "串口连接已关闭"})
				_ = ws.Close()
				return
			}
		}
	}()

	done := make(chan struct{})
	defer close(done)
	go func() {
		t := time.NewTicker(25 * time.Second)
		defer t.Stop()
		for {
			select {
			case <-done:
				return
			case <-t.C:
				_ = ws.SetWriteDeadline(time.Now().Add(15 * time.Second))
				_ = ws.WriteMessage(websocket.PingMessage, nil)
			}
		}
	}()

	for {
		var msg ClientMessage
		if err := ws.ReadJSON(&msg); err != nil {
			break
		}
		if msg.Type == "input" && msg.Data != "" {
			if _, err := port.Write([]byte(msg.Data)); err != nil {
				log.Printf("串口写入失败: %v", err)
			}
		}
	}
}

func writeWS(ws *websocket.Conn, m ServerMessage) bool {
	return ws.WriteJSON(m) == nil
}

func isValidHost(h string) bool {
	if h == "" || len(h) > 253 {
		return false
	}
	for _, r := range h {
		if r == '.' || r == '-' ||
			(r >= '0' && r <= '9') ||
			(r >= 'a' && r <= 'z') ||
			(r >= 'A' && r <= 'Z') {
			continue
		}
		return false
	}
	return true
}

func isDigits(s string) bool {
	if s == "" || len(s) > 5 {
		return false
	}
	for _, r := range s {
		if r < '0' || r > '9' {
			return false
		}
	}
	return true
}

func handleVNCCheck(w http.ResponseWriter, r *http.Request) {
	host := r.URL.Query().Get("host")
	port := r.URL.Query().Get("port")
	if port == "" {
		port = "5900"
	}
	if !isValidHost(host) || !isDigits(port) {
		writeErr(w, http.StatusBadRequest, "主机或端口格式无效")
		return
	}
	conn, err := net.DialTimeout("tcp", net.JoinHostPort(host, port), 6*time.Second)
	if err != nil {
		writeErr(w, http.StatusBadRequest, "无法连接 VNC 服务: "+err.Error())
		return
	}
	_ = conn.Close()
	writeOK(w, nil)
}

func handleWSVNC(w http.ResponseWriter, r *http.Request) {
	host := r.URL.Query().Get("host")
	port := r.URL.Query().Get("port")
	if port == "" {
		port = "5900"
	}
	if !isValidHost(host) || !isDigits(port) {
		http.Error(w, "bad target", http.StatusBadRequest)
		return
	}
	conn, err := net.DialTimeout("tcp", net.JoinHostPort(host, port), 8*time.Second)
	if err != nil {
		http.Error(w, "dial failed", http.StatusBadGateway)
		return
	}
	defer conn.Close()

	ws, err := upgrader.Upgrade(w, r, nil)
	if err != nil {
		return
	}
	defer ws.Close()
	ws.SetReadLimit(1 << 22)

	done := make(chan struct{})
	go func() {
		buf := make([]byte, 32*1024)
		for {
			n, err := conn.Read(buf)
			if n > 0 {
				_ = ws.SetWriteDeadline(time.Now().Add(20 * time.Second))
				if werr := ws.WriteMessage(websocket.BinaryMessage, buf[:n]); werr != nil {
					_ = conn.Close()
					return
				}
			}
			if err != nil {
				_ = ws.Close()
				return
			}
		}
	}()

	defer func() { _ = conn.Close() }()
	for {
		mt, data, err := ws.ReadMessage()
		if err != nil {
			break
		}
		if mt == websocket.BinaryMessage || mt == websocket.TextMessage {
			_ = conn.SetWriteDeadline(time.Now().Add(20 * time.Second))
			if _, werr := conn.Write(data); werr != nil {
				break
			}
		}
	}
	select {
	case <-done:
	default:
	}
}

var rdpCandidates = []struct {
	Path string
	Name string
}{
	{"/Applications/Windows App.app", "Windows App"},
	{"/Applications/Microsoft Remote Desktop.app", "Microsoft Remote Desktop"},
	{"~/Applications/Windows App.app", "Windows App"},
	{"~/Applications/Microsoft Remote Desktop.app", "Microsoft Remote Desktop"},
}

func detectRDPClient() string {
	for _, c := range rdpCandidates {
		if _, err := os.Stat(expandHome(c.Path)); err == nil {
			return c.Name
		}
	}
	return ""
}

func handleRDPClient(w http.ResponseWriter, r *http.Request) {
	if runtime.GOOS == "windows" {
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		_ = json.NewEncoder(w).Encode(map[string]interface{}{
			"ok": true, "installed": true, "name": "远程桌面连接 (mstsc)",
		})
		return
	}
	name := detectRDPClient()
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	_ = json.NewEncoder(w).Encode(map[string]interface{}{
		"ok":        true,
		"installed": name != "",
		"name":      name,
	})
}

func handleRDPLaunch(w http.ResponseWriter, r *http.Request) {
	var req apiReq
	if err := json.NewDecoder(io.LimitReader(r.Body, 1<<20)).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, "请求格式错误")
		return
	}
	req.Host = strings.TrimSpace(req.Host)
	hostPart := req.Host
	if at := strings.LastIndex(hostPart, "@"); at >= 0 {
		hostPart = hostPart[at+1:]
	}
	if !isValidHost(hostPart) {
		writeErr(w, http.StatusBadRequest, "主机地址无效")
		return
	}
	if runtime.GOOS == "windows" {
		cmd := exec.Command("mstsc", "/v:"+hostPart)
		if err := cmd.Start(); err != nil {
			writeErr(w, http.StatusInternalServerError, "启动 mstsc 失败: "+err.Error())
			return
		}
		writeOK(w, map[string]interface{}{"name": "远程桌面连接 (mstsc)"})
		return
	}
	name := detectRDPClient()
	if name == "" {
		writeErr(w, http.StatusNotFound, "未找到本机 RDP 客户端，请先安装 Windows App（原 Microsoft Remote Desktop）：brew install --cask windows-app")
		return
	}
	url := "rdp://" + req.Host
	cmd := exec.Command("open", "-a", name, url)
	if err := cmd.Start(); err != nil {
		writeErr(w, http.StatusInternalServerError, "启动失败: "+err.Error())
		return
	}
	writeOK(w, map[string]interface{}{"name": name})
}

const linuxStatsCmd = "grep '^cpu ' /proc/stat; sleep 0.4; grep '^cpu ' /proc/stat; echo --MEM--; grep -E '^(MemTotal|MemAvailable|MemFree)' /proc/meminfo; echo --LOAD--; cat /proc/loadavg 2>/dev/null; echo --DF--; df -P -k /"

const darwinStatsCmd = "top -l 1 -n 0 | grep 'CPU usage'; sysctl -n hw.memsize; vm_stat; df -k / | sed -n '2p'; uptime"

func runRemoteCmd(client *ssh.Client, cmd string) (string, error) {
	sess, err := client.NewSession()
	if err != nil {
		return "", err
	}
	defer sess.Close()
	out, err := sess.CombinedOutput(cmd)
	return string(out), err
}

func handleStats(w http.ResponseWriter, r *http.Request) {
	sid := r.URL.Query().Get("sid")
	ls := lookupSession(sid)
	if ls == nil {
		writeErr(w, http.StatusNotFound, "会话不存在或已断开")
		return
	}
	stats, err := collectStats(ls.client)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	stats["ok"] = true
	_ = json.NewEncoder(w).Encode(stats)
}

func collectStats(client *ssh.Client) (map[string]interface{}, error) {
	out, lerr := runRemoteCmd(client, linuxStatsCmd)
	if lerr == nil && strings.Contains(out, "--MEM--") && strings.Contains(out, "cpu ") {
		if st, perr := parseLinuxStats(out); perr == nil {
			st["platform"] = "linux"
			return st, nil
		}
	}
	dout, derr := runRemoteCmd(client, darwinStatsCmd)
	if derr == nil && strings.Contains(dout, "CPU usage") {
		if st, perr := parseDarwinStats(dout); perr == nil {
			st["platform"] = "darwin"
			return st, nil
		}
	}
	return nil, errors.New("无法采集该服务器的资源信息（暂支持 Linux/macOS）")
}

func parseCPUFields(line string) (idleDelta, totalDelta float64, ok bool) {
	f := strings.Fields(line)
	if len(f) < 5 || f[0] != "cpu" {
		return 0, 0, false
	}
	var v [10]float64
	sum := 0.0
	for i := 1; i < len(f) && i < 11; i++ {
		n, err := strconv.ParseFloat(f[i], 64)
		if err != nil {
			return 0, 0, false
		}
		v[i-1] = n
		sum += n
	}
	idle := v[3] + v[4]
	return idle, sum, true
}

func parseLinuxStats(out string) (map[string]interface{}, error) {
	var cpuLines []string
	memTotal, memAvail := uint64(0), uint64(0)
	load := []float64{0, 0, 0}
	diskTotal, diskUsed := uint64(0), uint64(0)

	for _, line := range strings.Split(out, "\n") {
		line = strings.TrimRight(strings.TrimSpace(line), "\r")
		switch {
		case strings.HasPrefix(line, "cpu "):
			cpuLines = append(cpuLines, line)
		case strings.HasPrefix(line, "MemTotal:"):
			memTotal = parseKBField(line)
		case strings.HasPrefix(line, "MemAvailable:"):
			memAvail = parseKBField(line)
		case strings.HasPrefix(line, "MemFree:") && memAvail == 0:
			memAvail = parseKBField(line)
		case !strings.Contains(line, "--") && len(strings.Fields(line)) >= 5 && looksLikeLoadavg(line):
			fs := strings.Fields(line)
			load = parseThreeFloats(fs[0], fs[1], fs[2])
		case strings.HasPrefix(line, "/"):
			fs := strings.Fields(line)
			if len(fs) >= 4 {
				t, _ := strconv.ParseUint(fs[1], 10, 64)
				u, _ := strconv.ParseUint(fs[2], 10, 64)
				diskTotal = t * 1024
				diskUsed = u * 1024
			}
		}
	}
	if len(cpuLines) < 2 {
		return nil, errors.New("cpu 数据不足")
	}
	i1, t1, ok1 := parseCPUFields(cpuLines[0])
	i2, t2, ok2 := parseCPUFields(cpuLines[1])
	if !ok1 || !ok2 || t2 <= t1 {
		return nil, errors.New("cpu 数据无效")
	}
	cpu := 100 * (t2 - t1 - (i2 - i1)) / (t2 - t1)
	if cpu < 0 {
		cpu = 0
	}
	if memTotal == 0 {
		return nil, errors.New("内存数据缺失")
	}
	memUsed := memTotal - memAvail
	if memAvail > memTotal {
		memUsed = 0
	}
	return map[string]interface{}{
		"cpu":       round1(cpu),
		"memTotal":  memTotal * 1024,
		"memUsed":   memUsed * 1024,
		"diskTotal": diskTotal,
		"diskUsed":  diskUsed,
		"load":      load,
	}, nil
}

func looksLikeLoadavg(s string) bool {
	fs := strings.Fields(s)
	if len(fs) < 3 {
		return false
	}
	for i := 0; i < 3; i++ {
		if _, err := strconv.ParseFloat(fs[i], 64); err != nil {
			return false
		}
	}
	return true
}

func parseThreeFloats(a, b, c string) []float64 {
	out := make([]float64, 3)
	for i, s := range []string{a, b, c} {
		v, _ := strconv.ParseFloat(s, 64)
		out[i] = v
	}
	return out
}

func parseKBField(line string) uint64 {
	fs := strings.Fields(line)
	if len(fs) < 2 {
		return 0
	}
	v, _ := strconv.ParseUint(fs[1], 10, 64)
	return v
}

func round1(f float64) float64 {
	return math.Round(f*10) / 10
}

func parseDarwinStats(out string) (map[string]interface{}, error) {
	cpu := -1.0
	memTotal := uint64(0)
	pageSize := uint64(4096)
	pagesFree, pagesInactive := uint64(0), uint64(0)
	diskTotal, diskUsed := uint64(0), uint64(0)
	load := []float64{0, 0, 0}
	haveLoad := false

	for _, line := range strings.Split(out, "\n") {
		line = strings.TrimSpace(line)
		switch {
		case strings.Contains(line, "CPU usage"):
			re := regexp.MustCompile(`([\d.]+)% user, ([\d.]+)% sys`)
			m := re.FindStringSubmatch(line)
			if m != nil {
				u, _ := strconv.ParseFloat(m[1], 64)
				s, _ := strconv.ParseFloat(m[2], 64)
				cpu = u + s
			}
		case regexp.MustCompile(`^\d+$`).MatchString(line):
			v, _ := strconv.ParseUint(line, 10, 64)
			if memTotal == 0 {
				memTotal = v
			}
		case strings.Contains(line, "page size of"):
			re := regexp.MustCompile(`page size of (\d+) bytes`)
			m := re.FindStringSubmatch(line)
			if m != nil {
				ps, _ := strconv.ParseUint(m[1], 10, 64)
				if ps > 0 {
					pageSize = ps
				}
			}
		case strings.HasPrefix(line, "Pages free:"):
			pagesFree = parseDarwinPages(line)
		case strings.HasPrefix(line, "Pages inactive:"):
			pagesInactive = parseDarwinPages(line)
		case strings.HasPrefix(line, "/dev/"):
			fs := strings.Fields(line)
			if len(fs) >= 3 {
				t, _ := strconv.ParseUint(fs[1], 10, 64)
				u, _ := strconv.ParseUint(fs[2], 10, 64)
				diskTotal = t * 1024
				diskUsed = u * 1024
			}
		case strings.Contains(line, "load averages"):
			fs := strings.Fields(line)
			for i, f := range fs {
				if f == "averages:" || f == "average:" {
					if len(fs) > i+3 {
						load = parseThreeFloats(fs[i+1], fs[i+2], fs[i+3])
						haveLoad = true
					}
				}
			}
		}
	}
	if cpu < 0 || memTotal == 0 {
		return nil, errors.New("数据不完整")
	}
	_ = haveLoad
	avail := (pagesFree + pagesInactive) * pageSize
	memUsed := uint64(0)
	if memTotal > avail {
		memUsed = memTotal - avail
	}
	return map[string]interface{}{
		"cpu":       round1(cpu),
		"memTotal":  memTotal,
		"memUsed":   memUsed,
		"diskTotal": diskTotal,
		"diskUsed":  diskUsed,
		"load":      load,
	}, nil
}

var pagesRe = regexp.MustCompile(`(\d+)\.`)

func parseDarwinPages(line string) uint64 {
	m := pagesRe.FindStringSubmatch(line)
	if m == nil {
		return 0
	}
	v, _ := strconv.ParseUint(m[1], 10, 64)
	return v
}

const AppVersion = "1.7.0"

func openURL(url string) error {
	switch runtime.GOOS {
	case "darwin":
		return exec.Command("open", url).Start()
	case "windows":
		return exec.Command("rundll32", "url.dll,FileProtocolHandler", url).Start()
	default:
		return exec.Command("xdg-open", url).Start()
	}
}

func portAvailableTCP(p int) bool {
	ln, err := net.Listen("tcp", net.JoinHostPort("127.0.0.1", strconv.Itoa(p)))
	if err != nil {
		return false
	}
	_ = ln.Close()
	return true
}

func pickPortGo() int {
	for p := 45888; p <= 45929; p++ {
		if portAvailableTCP(p) {
			return p
		}
	}
	return 18888
}

func noCache(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-cache, no-store, must-revalidate")
		w.Header().Set("Pragma", "no-cache")
		next.ServeHTTP(w, r)
	})
}

func shellQuote(s string) string {
	return "'" + strings.ReplaceAll(s, "'", `'\''`) + "'"
}

func execKubectl(client *ssh.Client, timeoutSec int, args ...string) (string, error) {
	sess, err := client.NewSession()
	if err != nil {
		return "", err
	}
	defer sess.Close()

	var stdoutBuf, stderrBuf bytes.Buffer
	sess.Stdout = &stdoutBuf
	sess.Stderr = &stderrBuf

	quoted := make([]string, len(args))
	for i, a := range args {
		quoted[i] = shellQuote(a)
	}
	full := "kubectl " + strings.Join(quoted, " ")
	if timeoutSec > 0 && timeoutSec < 600 {
		full = fmt.Sprintf("timeout %d %s", timeoutSec, full)
	}

	if err := sess.Start(full); err != nil {
		return "", err
	}

	done := make(chan error, 1)
	go func() { done <- sess.Wait() }()

	select {
	case waitErr := <-done:
		if waitErr != nil {
			msg := strings.TrimSpace(stderrBuf.String())
			if msg == "" {
				msg = strings.TrimSpace(stdoutBuf.String())
			}
			if msg == "" {
				msg = waitErr.Error()
			}
			return stdoutBuf.String(), errors.New(msg)
		}
	case <-time.After(time.Duration(timeoutSec+5) * time.Second):
		_ = sess.Close()
		return "", errors.New("kubectl 执行超时")
	}
	return stdoutBuf.String(), nil
}

func k8sClient(w http.ResponseWriter, r *http.Request) (*liveSession, error) {
	sid := r.URL.Query().Get("sid")
	ls := lookupSession(sid)
	if ls == nil {
		writeErr(w, http.StatusNotFound, "会话不存在或已断开")
		return nil, errors.New("no session")
	}
	return ls, nil
}

func handleK8sCheck(w http.ResponseWriter, r *http.Request) {
	ls, err := k8sClient(w, r)
	if err != nil {
		return
	}
	out, err := execKubectl(ls.client, 12, "get", "namespaces", "-o", "name")
	if err != nil {
		writeErr(w, http.StatusBadRequest, "该服务器未检测到可用的 kubectl: "+err.Error())
		return
	}
	writeOK(w, map[string]interface{}{"namespaces": parseNSNames(out)})
}

func parseNSNames(out string) []string {
	var list []string
	for _, line := range strings.Split(strings.TrimSpace(out), "\n") {
		line = strings.TrimSpace(line)
		if strings.HasPrefix(line, "namespace/") {
			list = append(list, strings.TrimPrefix(line, "namespace/"))
		}
	}
	return list
}

func handleK8sGet(w http.ResponseWriter, r *http.Request) {
	ls, err := k8sClient(w, r)
	if err != nil {
		return
	}
	q := r.URL.Query()
	res := q.Get("res")
	ns := q.Get("ns")
	name := q.Get("name")
	out := q.Get("out")
	if res == "" {
		writeErr(w, http.StatusBadRequest, "缺少资源类型")
		return
	}
	args := []string{"get", res}
	switch ns {
	case "-A":
		args = append(args, "-A")
	case "", "-":
	default:
		args = append(args, "-n", ns)
	}
	if name != "" {
		args = append(args, name)
	}
	if out == "" {
		out = "json"
	}
	args = append(args, "-o", out)
	result, err := execKubectl(ls.client, 20, args...)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	_, _ = w.Write([]byte(result))
}

func handleK8sDescribe(w http.ResponseWriter, r *http.Request) {
	ls, err := k8sClient(w, r)
	if err != nil {
		return
	}
	q := r.URL.Query()
	res, ns, name := q.Get("res"), q.Get("ns"), q.Get("name")
	if res == "" || name == "" {
		writeErr(w, http.StatusBadRequest, "缺少参数")
		return
	}
	args := []string{"describe", res, name}
	if ns != "" && ns != "-A" {
		args = append(args, "-n", ns)
	}
	result, err := execKubectl(ls.client, 20, args...)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	writeOK(w, map[string]interface{}{"text": result})
}

func handleK8sYaml(w http.ResponseWriter, r *http.Request) {
	ls, err := k8sClient(w, r)
	if err != nil {
		return
	}
	q := r.URL.Query()
	res, ns, name := q.Get("res"), q.Get("ns"), q.Get("name")
	if res == "" || name == "" {
		writeErr(w, http.StatusBadRequest, "缺少参数")
		return
	}
	args := []string{"get", res, name, "-o", "yaml"}
	if ns != "" && ns != "-A" {
		args = append(args, "-n", ns)
	}
	result, err := execKubectl(ls.client, 20, args...)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	writeOK(w, map[string]interface{}{"yaml": result})
}

func handleK8sLogs(w http.ResponseWriter, r *http.Request) {
	ls, err := k8sClient(w, r)
	if err != nil {
		return
	}
	q := r.URL.Query()
	pod, container := q.Get("pod"), q.Get("container")
	if pod == "" {
		writeErr(w, http.StatusBadRequest, "缺少 Pod 名")
		return
	}
	args := []string{"logs", pod, "--tail=200"}
	if container != "" {
		args = append(args, "-c", container)
	}
	if ns := q.Get("ns"); ns != "" && ns != "-A" {
		args = append(args, "-n", ns)
	}
	result, err := execKubectl(ls.client, 25, args...)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	writeOK(w, map[string]interface{}{"text": result})
}

func handleK8sApply(w http.ResponseWriter, r *http.Request) {
	var req apiReq
	if err := json.NewDecoder(io.LimitReader(r.Body, 4<<20)).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, "请求格式错误")
		return
	}
	ls := lookupSession(req.Sid)
	if ls == nil {
		writeErr(w, http.StatusNotFound, "会话不存在或已断开")
		return
	}
	yamlText := strings.TrimSpace(req.Yaml)
	if yamlText == "" {
		writeErr(w, http.StatusBadRequest, "YAML 内容为空")
		return
	}
	sess, err := ls.client.NewSession()
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	defer sess.Close()
	var stdoutBuf, stderrBuf bytes.Buffer
	sess.Stdout = &stdoutBuf
	sess.Stderr = &stderrBuf
	sess.Stdin = strings.NewReader(yamlText)
	if err := sess.Start("kubectl apply -f -"); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	done := make(chan error, 1)
	go func() { done <- sess.Wait() }()
	select {
	case waitErr := <-done:
		if waitErr != nil {
			msg := strings.TrimSpace(stderrBuf.String())
			if msg == "" {
				msg = waitErr.Error()
			}
			writeErr(w, http.StatusBadRequest, msg)
			return
		}
	case <-time.After(60 * time.Second):
		_ = sess.Close()
		writeErr(w, http.StatusGatewayTimeout, "apply 超时")
		return
	}
	writeOK(w, map[string]interface{}{"output": stdoutBuf.String()})
}

func handleK8sDelete(w http.ResponseWriter, r *http.Request) {
	var req apiReq
	if err := json.NewDecoder(io.LimitReader(r.Body, 1<<20)).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, "请求格式错误")
		return
	}
	ls := lookupSession(req.Sid)
	if ls == nil {
		writeErr(w, http.StatusNotFound, "会话不存在或已断开")
		return
	}
	if req.Res == "" || req.Name == "" {
		writeErr(w, http.StatusBadRequest, "缺少资源类型或名称")
		return
	}
	args := []string{"delete", req.Res, req.Name}
	if req.NS != "" && req.NS != "-A" {
		args = append(args, "-n", req.NS)
	}
	result, err := execKubectl(ls.client, 30, args...)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	writeOK(w, map[string]interface{}{"output": result})
}

func main() {
	listen := flag.String("listen", "", `监听地址，留空则自动选择 127.0.0.1:45888 起的固定端口`)
	openBrowser := flag.Bool("open", true, "启动后自动打开浏览器")
	flag.Parse()

	addr := strings.TrimSpace(*listen)
	if addr == "" {
		addr = net.JoinHostPort("127.0.0.1", strconv.Itoa(pickPortGo()))
	}

	sub, err := fs.Sub(staticFS, "static")
	if err != nil {
		log.Fatal(err)
	}

	mux := http.NewServeMux()
	mux.HandleFunc("/ws", handleWS)
	mux.HandleFunc("/ws/serial", handleWSSerial)
	mux.HandleFunc("/ws/vnc", handleWSVNC)
	mux.HandleFunc("/api/version", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		_ = json.NewEncoder(w).Encode(map[string]string{"version": AppVersion, "os": runtime.GOOS})
	})
	mux.HandleFunc("/api/vnc/check", handleVNCCheck)
	mux.HandleFunc("/api/rdp/client", handleRDPClient)
	mux.HandleFunc("/api/rdp/launch", handleRDPLaunch)
	mux.HandleFunc("/api/sftp/list", handleSFTPList)
	mux.HandleFunc("/api/sftp/mkdir", handleSFTPMkdir)
	mux.HandleFunc("/api/sftp/delete", handleSFTPDelete)
	mux.HandleFunc("/api/sftp/rename", handleSFTPRename)
	mux.HandleFunc("/api/transfer/down", handleTransferDown)
	mux.HandleFunc("/api/transfer/up", handleTransferUp)
	mux.HandleFunc("/api/local/list", handleLocalList)
	mux.HandleFunc("/api/serial/ports", handleSerialPorts)
	mux.HandleFunc("/api/stats", handleStats)
	mux.HandleFunc("/api/k8s/check", handleK8sCheck)
	mux.HandleFunc("/api/k8s/get", handleK8sGet)
	mux.HandleFunc("/api/k8s/describe", handleK8sDescribe)
	mux.HandleFunc("/api/k8s/yaml", handleK8sYaml)
	mux.HandleFunc("/api/k8s/logs", handleK8sLogs)
	mux.HandleFunc("/api/k8s/apply", handleK8sApply)
	mux.HandleFunc("/api/k8s/delete", handleK8sDelete)
	mux.Handle("/", noCache(http.FileServer(http.FS(sub))))

	srv := &http.Server{
		Addr:              addr,
		Handler:           mux,
		ReadHeaderTimeout: 15 * time.Second,
	}

	url := "http://" + addr
	log.Printf("MacSSH v%s 已启动: %s", AppVersion, url)
	if *openBrowser {
		go func() {
			time.Sleep(300 * time.Millisecond)
			if err := openURL(url); err != nil {
				log.Printf("打开浏览器失败: %v", err)
			}
		}()
	}
	if err := srv.ListenAndServe(); err != nil {
		log.Fatal(err)
	}
}
