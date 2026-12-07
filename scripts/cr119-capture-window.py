"""仅截取本次隔离进程的窗口，包含原生子WebView，不截其他应用。"""
import sys,ctypes as c,json
from ctypes import wintypes as w
from PIL import Image
pid=int(sys.argv[1]);target=sys.argv[2]
u=c.WinDLL('user32',use_last_error=True);g=c.WinDLL('gdi32',use_last_error=True)
u.GetWindowRect.argtypes=[w.HWND,c.POINTER(w.RECT)];u.IsWindowVisible.argtypes=[w.HWND];u.GetWindowThreadProcessId.argtypes=[w.HWND,c.POINTER(w.DWORD)];u.GetWindowDC.argtypes=[w.HWND];u.PrintWindow.argtypes=[w.HWND,w.HDC,w.UINT];u.ReleaseDC.argtypes=[w.HWND,w.HDC]
g.CreateCompatibleDC.argtypes=[w.HDC];g.CreateCompatibleBitmap.argtypes=[w.HDC,c.c_int,c.c_int];g.SelectObject.argtypes=[w.HDC,w.HANDLE];g.DeleteObject.argtypes=[w.HANDLE];g.DeleteDC.argtypes=[w.HDC];g.GetDIBits.argtypes=[w.HDC,w.HBITMAP,w.UINT,w.UINT,c.c_void_p,c.c_void_p,w.UINT]
u.SetProcessDPIAware();handles=[]
@c.WINFUNCTYPE(w.BOOL,w.HWND,w.LPARAM)
def visit(hwnd,param):
 p=w.DWORD();u.GetWindowThreadProcessId(hwnd,c.byref(p))
 if p.value==pid and u.IsWindowVisible(hwnd):handles.append(hwnd)
 return True
u.EnumWindows(visit,0)
if not handles:raise RuntimeError('隔离进程无可见窗口')
hwnd=max(handles,key=lambda h:(lambda r:(u.GetWindowRect(h,c.byref(r)),(r.right-r.left)*(r.bottom-r.top)))(w.RECT())[1])
rect=w.RECT();u.GetWindowRect(hwnd,c.byref(rect));width=rect.right-rect.left;height=rect.bottom-rect.top
u.GetWindowDC.restype=w.HDC;g.CreateCompatibleDC.restype=w.HDC;g.CreateCompatibleBitmap.restype=w.HBITMAP;g.SelectObject.restype=w.HANDLE
dc=u.GetWindowDC(hwnd);mem=g.CreateCompatibleDC(dc);bitmap=g.CreateCompatibleBitmap(dc,width,height);old=g.SelectObject(mem,bitmap)
class BITMAPINFOHEADER(c.Structure):_fields_=[('size',w.DWORD),('width',w.LONG),('height',w.LONG),('planes',w.WORD),('bits',w.WORD),('compression',w.DWORD),('imageSize',w.DWORD),('x',w.LONG),('y',w.LONG),('colors',w.DWORD),('important',w.DWORD)]
header=BITMAPINFOHEADER(c.sizeof(BITMAPINFOHEADER),width,-height,1,32,0,0,0,0,0,0);buffer=c.create_string_buffer(width*height*4)
if not u.PrintWindow(hwnd,mem,2):raise RuntimeError('PrintWindow失败')
g.GetDIBits(mem,bitmap,0,height,buffer,c.byref(header),0);image=Image.frombuffer('RGB',(width,height),buffer,'raw','BGRX',0,1)
if len(sys.argv)>3:
 metrics=json.load(open(sys.argv[3],encoding='utf-8'));panel=metrics['panel'];dpr=metrics['dpr'];origin=w.POINT(0,0)
 u.ClientToScreen.argtypes=[w.HWND,c.POINTER(w.POINT)];u.ClientToScreen(hwnd,c.byref(origin))
 left=round(origin.x-rect.left+panel['x']*dpr);top=round(origin.y-rect.top+panel['y']*dpr)
 image=image.crop((left,top,left+round(panel['width']*dpr),top+round(panel['height']*dpr)))
image.save(target)
g.SelectObject(mem,old);g.DeleteObject(bitmap);g.DeleteDC(mem);u.ReleaseDC(hwnd,dc)
