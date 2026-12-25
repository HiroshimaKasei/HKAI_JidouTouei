<#
.SYNOPSIS
  Put the AI自動投影 icon on the Desktop of this Windows user. No administrator rights needed.

.DESCRIPTION
  Uses the Unicode shell interface (IShellLinkW). WScript.Shell must not be used here: it converts names to the
  system code page, so on a Windows that is not set to Japanese it tried to save "AI????.lnk" and failed.

.PARAMETER Folder
  Where to put it. Default: the Desktop of this user (also when OneDrive has moved it).
#>
param(
    [string]$Folder,
    [string]$Name
)
. "$PSScriptRoot\_common.ps1"

if (-not $Folder) { $Folder = [Environment]::GetFolderPath('DesktopDirectory') }
if (-not $Name) { $Name = $AppName }
$target = Join-Path $Root 'bat\start.bat'
$icon = Join-Path $Frontend 'public\inspection-camera.ico'
foreach ($needed in $target, $icon, $Folder) { if (-not (Test-Path -LiteralPath $needed)) { throw "$needed not found" } }

Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;
using System.Text;
namespace Hkai {
  [ComImport, Guid("00021401-0000-0000-C000-000000000046")] class ShellLink { }
  [ComImport, InterfaceType(ComInterfaceType.InterfaceIsIUnknown), Guid("000214F9-0000-0000-C000-000000000046")]
  interface IShellLinkW {
    void GetPath([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder file, int max, IntPtr data, uint flags);
    void GetIDList(out IntPtr list);
    void SetIDList(IntPtr list);
    void GetDescription([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder name, int max);
    void SetDescription([MarshalAs(UnmanagedType.LPWStr)] string name);
    void GetWorkingDirectory([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder dir, int max);
    void SetWorkingDirectory([MarshalAs(UnmanagedType.LPWStr)] string dir);
    void GetArguments([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder args, int max);
    void SetArguments([MarshalAs(UnmanagedType.LPWStr)] string args);
    void GetHotkey(out short key);
    void SetHotkey(short key);
    void GetShowCmd(out int show);
    void SetShowCmd(int show);
    void GetIconLocation([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder path, int max, out int index);
    void SetIconLocation([MarshalAs(UnmanagedType.LPWStr)] string path, int index);
    void SetRelativePath([MarshalAs(UnmanagedType.LPWStr)] string path, uint reserved);
    void Resolve(IntPtr window, uint flags);
    void SetPath([MarshalAs(UnmanagedType.LPWStr)] string file);
  }
  public static class Shortcut {
    [DllImport("shell32.dll")] static extern void SHChangeNotify(int id, uint flags, IntPtr a, IntPtr b);
    public static void Save(string link, string target, string folder, string icon, string description) {
      var shell = (IShellLinkW)new ShellLink();
      shell.SetPath(target); shell.SetWorkingDirectory(folder); shell.SetIconLocation(icon, 0);
      shell.SetDescription(description);
      shell.SetShowCmd(7); // minimised: start.bat is gone after a moment
      ((IPersistFile)shell).Save(link, true);
      SHChangeNotify(0x08000000, 0, IntPtr.Zero, IntPtr.Zero); // Explorer redraws the icon
    }
    // { target, working folder, icon, description }
    public static string[] Read(string link) {
      var shell = (IShellLinkW)new ShellLink();
      ((IPersistFile)shell).Load(link, 0);
      var text = new StringBuilder[4]; int index;
      for (int i = 0; i < 4; i++) text[i] = new StringBuilder(1024);
      shell.GetPath(text[0], 1024, IntPtr.Zero, 4); shell.GetWorkingDirectory(text[1], 1024);
      shell.GetIconLocation(text[2], 1024, out index); shell.GetDescription(text[3], 1024);
      return Array.ConvertAll(text, t => t.ToString());
    }
  }
}
'@

$link = Join-Path $Folder "$Name.lnk"
[Hkai.Shortcut]::Save($link, $target, $Root, $icon, $Name)
$saved = [Hkai.Shortcut]::Read($link)
if ($saved[0] -ne $target -or $saved[1] -ne $Root -or $saved[2] -ne $icon) { throw "The shortcut was not saved correctly: $($saved -join ' | ')" }
Write-Host "[OK] $link" -ForegroundColor Green
